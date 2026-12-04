// GET /api/archivo?p=onepagers/...pdf  (protegido por middleware.js)
// Entrega un one pager guardado en Vercel Blob (privado): solo lo ven quienes iniciaron sesión en el Hub.
import { get } from "@vercel/blob";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { hayArchivos } from "../lib/datos.js";

export default async function handler(req, res) {
  const p = new URL(req.url, "https://x").searchParams.get("p") || "";
  if (!/^onepagers\/[A-Za-z0-9._-]+\.(pdf|jpg)$/.test(p)) return res.status(400).json({ error: "Archivo inválido" });
  if (!hayArchivos()) return res.status(503).json({ error: "Falta conectar Vercel Blob" });
  try {
    const r = await get(p, { access: "private" });
    if (!r || r.statusCode !== 200) return res.status(404).json({ error: "No encontramos el archivo" });
    // Se manda en streaming: así no aplica el límite de 4,5 MB de las respuestas de Vercel.
    res.statusCode = 200;
    res.setHeader("Content-Type", p.endsWith(".jpg") ? "image/jpeg" : "application/pdf");
    res.setHeader("Content-Disposition", "inline");
    res.setHeader("Cache-Control", "private, max-age=3600");
    if (r.blob && r.blob.size) res.setHeader("Content-Length", String(r.blob.size));
    await pipeline(Readable.fromWeb(r.stream), res);
    return;
  } catch (e) {
    console.error(e);
    if (res.headersSent) return res.end();
    return res.status(502).json({ error: "No pudimos leer el archivo" });
  }
}
