// GET /api/archivo?p=onepagers/...pdf  (protegido por middleware.js)
// Entrega un one pager guardado en Vercel Blob (privado): solo lo ven quienes iniciaron sesión en el Hub.
import { get, issueSignedToken, presignUrl } from "@vercel/blob";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { hayArchivos, quien } from "../lib/datos.js";

// Videos: link firmado de Blob, válido 1 hora (el video se baja directo de Blob y puede adelantarse).
const firmados = new Map();
async function linkVideo(p) {
  const c = firmados.get(p);
  if (c && c.hasta - Date.now() > 10 * 60000) return c.url;
  const hasta = Date.now() + 3600000;
  const token = await issueSignedToken({ pathname: p, operations: ["get"], validUntil: hasta });
  const { presignedUrl } = await presignUrl(token, { operation: "get", pathname: p, access: "private", validUntil: hasta });
  firmados.set(p, { url: presignedUrl, hasta });
  return presignedUrl;
}

export default async function handler(req, res) {
  const p = new URL(req.url, "https://x").searchParams.get("p") || "";
  if (!/^onepagers\/[A-Za-z0-9._-]+\.(pdf|jpg|mp4)$/.test(p)) return res.status(400).json({ error: "Archivo inválido" });
  if (!hayArchivos()) return res.status(503).json({ error: "Falta conectar Vercel Blob" });
  if (!(await quien(req))) return res.status(401).json({ error: "Iniciá sesión" });   // también corta a un FA dado de baja
  if (p.endsWith(".mp4")) {
    try { res.setHeader("Cache-Control", "private, no-store"); res.writeHead(302, { Location: await linkVideo(p) }); return res.end(); }
    catch (e) { console.error("video firmado", e); }   // si falla, se manda por acá
  }
  try {
    // Los videos piden partes (Range) para poder adelantar: se le pasa el pedido a Blob y se responde 206.
    const rango = /^bytes=\d*-\d*$/.test(String(req.headers.range || "")) ? req.headers.range : "";
    const r = await get(p, { access: "private", ...(rango ? { headers: { Range: rango } } : {}) });
    if (!r || r.statusCode !== 200) return res.status(404).json({ error: "No encontramos el archivo" });
    // Se manda en streaming: así no aplica el límite de 4,5 MB de las respuestas de Vercel.
    const parcial = r.headers && r.headers.get("content-range");
    res.statusCode = parcial ? 206 : 200;
    if (parcial) res.setHeader("Content-Range", parcial);
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Type", p.endsWith(".jpg") ? "image/jpeg" : p.endsWith(".mp4") ? "video/mp4" : "application/pdf");
    res.setHeader("Content-Disposition", "inline");
    res.setHeader("Cache-Control", "private, max-age=3600");
    const largo = (r.headers && r.headers.get("content-length")) || (r.blob && r.blob.size);
    if (largo) res.setHeader("Content-Length", String(largo));
    await pipeline(Readable.fromWeb(r.stream), res);
    return;
  } catch (e) {
    console.error(e);
    if (res.headersSent) return res.end();
    return res.status(502).json({ error: "No pudimos leer el archivo" });
  }
}
