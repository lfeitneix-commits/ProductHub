// POST /api/subir  (solo EDITORES)  cuerpo: el PDF (application/octet-stream), encabezado x-producto: id
// Guarda el one pager en Vercel Blob como archivo PRIVADO y devuelve la ruta para verlo desde el Hub (/api/archivo).
// PDFs de más de 4 MB: el navegador pide acá un permiso (JSON de @vercel/blob/client) y sube el archivo directo a Blob.
import { put, issueSignedToken } from "@vercel/blob";
import { handleUpload, handleUploadPresigned } from "@vercel/blob/client";
import { hayArchivos, quien, idValido } from "../lib/datos.js";

const MAX = 4 * 1024 * 1024; // las funciones de Vercel aceptan hasta 4,5 MB por pedido
const MAX_DIRECTO = 100 * 1024 * 1024; // subida directa a Blob (sin pasar por la función)

async function leerCuerpo(req) {
  if (Buffer.isBuffer(req.body)) return req.body;
  const partes = []; let total = 0;
  for await (const c of req) { total += c.length; if (total > MAX) throw Object.assign(new Error("grande"), { code: 413 }); partes.push(c); }
  return Buffer.concat(partes);
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ error: "Usá POST" }); }
  const u = await quien(req);
  if (!u) return res.status(401).json({ error: "Iniciá sesión con tu cuenta de Neix" });
  if (!u.editor) return res.status(403).json({ error: "Solo los editores pueden subir archivos" });
  if (!hayArchivos()) return res.status(503).json({ error: "Falta conectar Vercel Blob" });
  if (String(req.headers["content-type"] || "").includes("application/json")) {
    // Permiso para subida directa: solo PDFs, dentro de onepagers/, con sufijo al azar.
    try {
      const body = typeof req.body === "object" && req.body ? req.body : JSON.parse((await leerCuerpo(req)).toString("utf8") || "{}");
      // PDF (one pagers e instructivos, hasta 100 MB) o video MP4 de un instructivo (hasta 200 MB).
      const rutaOk = (p) => { if (!/^onepagers\/[A-Za-z0-9._-]+\.(pdf|mp4)$/.test(p)) throw new Error("Ruta inválida"); };
      const reglas = (p) => p.endsWith(".mp4") ? { allowedContentTypes: ["video/mp4"], maximumSizeInBytes: 200 * 1024 * 1024 } : { allowedContentTypes: ["application/pdf"], maximumSizeInBytes: MAX_DIRECTO };
      let r;
      if (body.type === "blob.generate-presigned-url") {
        // Sistema nuevo de Vercel Blob (BLOB_STORE_ID, sin clave de escritura): URL prefirmada solo para esta ruta.
        r = await handleUploadPresigned({
          request: req, body, webhookPublicKey: process.env.BLOB_WEBHOOK_PUBLIC_KEY || "sin-callback",
          getSignedToken: async (pathname) => {
            rutaOk(pathname);
            const token = await issueSignedToken({ pathname, operations: ["put"], ...reglas(pathname) });
            return { token, urlOptions: { addRandomSuffix: true } };
          },
        });
      } else if (body.type === "blob.generate-client-token") {
        r = await handleUpload({
          request: req, body,
          onBeforeGenerateToken: async (pathname) => {
            rutaOk(pathname);
            return { ...reglas(pathname), addRandomSuffix: true };
          },
        });
      } else return res.status(400).json({ error: "Pedido inválido" });
      return res.status(200).json(r);
    } catch (e) {
      console.error("subida directa", e);
      return res.status(400).json({ error: "No pudimos autorizar la subida: " + String(e && e.message || e).slice(0, 200) });
    }
  }
  const id = String(req.headers["x-producto"] || "");
  if (!idValido(id)) return res.status(400).json({ error: "Producto inválido" });
  try {
    const buf = await leerCuerpo(req);
    if (buf.length > MAX) return res.status(413).json({ error: "El PDF supera los 4 MB" });
    const imagen = req.headers["x-tipo"] === "imagen";   // portada de un instructivo (JPEG)
    if (imagen ? !(buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) : buf.subarray(0, 5).toString("latin1") !== "%PDF-") return res.status(400).json({ error: imagen ? "Tiene que ser una imagen JPG" : "Tiene que ser un PDF" });
    const b = await put(`onepagers/${id}.${imagen ? "jpg" : "pdf"}`, buf, { access: "private", contentType: imagen ? "image/jpeg" : "application/pdf", addRandomSuffix: true });
    return res.status(200).json({ id: "api/archivo?p=" + encodeURIComponent(b.pathname) });
  } catch (e) {
    if (e.code === 413) return res.status(413).json({ error: "El PDF supera los 4 MB" });
    console.error(e);
    return res.status(502).json({ error: "No pudimos guardar el archivo" });
  }
}
