// GET /api/auth/ingresar?next=/ruta  ->  pantalla de entrada del Hub (botón "Entrar con Microsoft")
import { enviarPagina } from "../../lib/pagina.js";
import { hayGoogle, cuentaRecordada } from "../../lib/auth.js";

export default async function handler(req, res) {
  const url = new URL(req.url, "https://x");
  let destino = url.searchParams.get("next") || "/";
  if (!destino.startsWith("/") || destino.startsWith("//")) destino = "/";
  if (url.searchParams.get("baja")) return enviarPagina(res, 200, {
    titulo: "Tu acceso al Hub terminó",
    texto: "Tu cuenta ya no está habilitada para entrar al Hub. Si creés que es un error, hablá con tu contacto en Neix.",
    links: [{ href: "/api/auth/ingresar", texto: "Entrar con otra cuenta" }],
  });
  const yo = await cuentaRecordada(req);   // la cuenta con la que entró la última vez: Microsoft (o Google) entra con esa, sin elegirla
  enviarPagina(res, 200, {
    titulo: "Ingresá al Hub de Productos",
    texto: yo ? `Entrás con ${yo.email.replace(/[<>&"]/g, "")}.` : "",
    boton: { href: "/api/auth/login?" + (yo && yo.prov === "ms" ? "rapido=1&" : "") + "next=" + encodeURIComponent(destino), texto: "Entrar con Microsoft", microsoft: true },
    boton2: hayGoogle() ? { href: "/api/auth/login?prov=google&next=" + encodeURIComponent(destino), texto: "Entrar con Google", google: true } : null,
    links: [{ href: "/api/auth/login?cuenta=1&next=" + encodeURIComponent(destino), texto: "Entrar con otra cuenta" }],
  });
}
