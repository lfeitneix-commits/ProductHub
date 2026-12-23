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
  const yo = cuentaRecordada(req);   // la cuenta con la que entró la última vez: Microsoft (o Google) entra con esa, sin elegirla
  enviarPagina(res, 200, {
    titulo: "Ingresá al Hub de Productos",
    texto: yo ? `Entrás con ${yo.email.replace(/[<>&"]/g, "")}.` : "",
    boton: { href: "/api/auth/login?next=" + encodeURIComponent(destino), texto: "Entrar con Microsoft", microsoft: true },
    boton2: hayGoogle() ? { href: "/api/auth/login?prov=google&next=" + encodeURIComponent(destino), texto: "Entrar con Google", google: true } : null,
    links: [{ href: "/api/auth/login?cuenta=1&next=" + encodeURIComponent(destino), texto: "Entrar con otra cuenta" }],
    // Con la cuenta recordada: Microsoft valida en un recuadro invisible y se entra sin ver su pantalla.
    // Si Microsoft necesita algo (contraseña, permiso) o no contesta en 10 segundos, se abre su pantalla como siempre.
    script: yo && yo.prov === "ms" ? `(function(){var D=${JSON.stringify(destino).replace(/</g, "\\u003c")},b=document.querySelector(".btn"),listo=false;
function ver(){if(listo)return;listo=true;location.href="/api/auth/login?ver=1&next="+encodeURIComponent(D);}
b.addEventListener("click",function(e){e.preventDefault();b.classList.add("va");var s=b.querySelector("span");if(s)s.textContent="Entrando…";
var f=document.createElement("iframe");f.style.display="none";f.src="/api/auth/login?marco=1&next="+encodeURIComponent(D);document.body.appendChild(f);setTimeout(ver,10000);});
addEventListener("message",function(m){if(m.origin!==location.origin||!m.data||!m.data.neix)return;if(m.data.neix==="ok"){listo=true;location.href=D;}else ver();});})();` : "",
  });
}
