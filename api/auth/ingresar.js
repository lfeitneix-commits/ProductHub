// GET /api/auth/ingresar?next=/ruta  ->  pantalla de entrada del Hub (botón "Entrar con Microsoft")
import { enviarPagina } from "../../lib/pagina.js";
import { hayGoogle, cuentaRecordada } from "../../lib/auth.js";

export default function handler(req, res) {
  const url = new URL(req.url, "https://x");
  let destino = url.searchParams.get("next") || "/";
  if (!destino.startsWith("/") || destino.startsWith("//")) destino = "/";
  if (url.searchParams.get("baja")) return enviarPagina(res, 200, {
    titulo: "Tu acceso al Hub terminó",
    texto: "Tu cuenta ya no está habilitada para entrar al Hub. Si creés que es un error, hablá con tu contacto en Neix.",
    links: [{ href: "/api/auth/ingresar", texto: "Entrar con otra cuenta" }],
  });
  // Ya entró antes en este navegador: directo a Microsoft (o Google) con su cuenta. Tras "Salir" (?salio=1) se muestra la pantalla.
  const yo = url.searchParams.get("salio") ? null : cuentaRecordada(req);
  if (yo) {
    res.setHeader("Cache-Control", "no-store");
    res.writeHead(302, { Location: "/api/auth/login?" + (yo.prov === "google" ? "prov=google&" : "") + "next=" + encodeURIComponent(destino) });
    return res.end();
  }
  enviarPagina(res, 200, {
    titulo: "Ingresá al Hub de Productos",
    boton: { href: "/api/auth/login?next=" + encodeURIComponent(destino), texto: "Entrar con Microsoft", microsoft: true },
    boton2: hayGoogle() ? { href: "/api/auth/login?prov=google&next=" + encodeURIComponent(destino), texto: "Entrar con Google", google: true } : null,
    links: [{ href: "/api/auth/login?cuenta=1&next=" + encodeURIComponent(destino), texto: "Entrar con otra cuenta" }],
  });
}
