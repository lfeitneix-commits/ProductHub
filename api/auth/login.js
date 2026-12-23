// GET /api/auth/login?next=/ruta  ->  ventana de inicio de sesión de Microsoft (cuenta de Neix)
// GET /api/auth/login?mail=1      ->  lo mismo, pidiendo además permiso para enviar mails desde la casilla del asesor
// GET /api/auth/login?prov=google ->  ventana de Google (FAs con Gmail o mail de empresa en Google)
// GET /api/auth/login?rapido=1    ->  con la cuenta recordada en este navegador y el permiso de Outlook ya dado, Microsoft
//                                     confirma la cuenta desde el servidor (sin mostrar su pantalla). Si no se puede, su pantalla de siempre.
import { CFG, GOOGLE, hayGoogle, ESTADO, SESION, SCOPE_MAIL, firmar, azar, cookie, origen, cuentaRecordada, habilitado, decodificarJWT, segundosHastaFinDelDia, cifrar, descifrar, cookieMail, cookieCuenta } from "../../lib/auth.js";
import { leerPermisoMail, guardarPermisoMail } from "../../lib/datos.js";

// Entrada sin pantalla de Microsoft: renueva el acceso con el permiso de Outlook guardado y Microsoft devuelve la identidad.
// Si la cuenta se dio de baja, cambió la contraseña o se revocó el permiso, Microsoft lo rechaza y se entra de la forma normal.
async function entrarRapido(yo) {
  const g = await descifrar(await leerPermisoMail(yo.email).catch(() => null));
  if (!g || g.email !== yo.email || !g.rt) return null;
  const r = await fetch(`https://login.microsoftonline.com/${CFG.tenantId}/oauth2/v2.0/token`, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CFG.clientId, client_secret: CFG.clientSecret, grant_type: "refresh_token", refresh_token: g.rt, scope: SCOPE_MAIL }),
  });
  const tok = await r.json().catch(() => ({}));
  if (!r.ok || !tok.id_token) { console.error("entrar rapido", r.status, tok.error); return null; }
  const id = decodificarJWT(tok.id_token), email = String(id.preferred_username || id.email || id.upn || "").toLowerCase();
  if (id.aud !== CFG.clientId || id.tid !== CFG.tenantId || email !== yo.email || !habilitado(email)) return null;
  const rt = tok.refresh_token || g.rt;
  if (tok.refresh_token) await guardarPermisoMail(email, await cifrar({ rt, email })).catch((e) => console.error("guardar permiso mail", e));
  const dura = segundosHastaFinDelDia();
  const sesion = await firmar({ email, nombre: id.name || "", rol: "neix", sid: azar().slice(0, 12), exp: Math.floor(Date.now() / 1000 + dura) });
  return [cookie(SESION, sesion, dura), await cookieMail(email, rt), await cookieCuenta(email, "ms")];
}

export default async function handler(req, res) {
  if (!CFG.clientSecret || !CFG.sessionSecret) { res.statusCode = 503; res.setHeader("Content-Type", "text/plain; charset=utf-8"); return res.end("Falta configurar el acceso (AZURE_CLIENT_SECRET y SESSION_SECRET en Vercel)."); }
  const url = new URL(req.url, "https://x");
  let destino = url.searchParams.get("next") || "/";
  if (!destino.startsWith("/") || destino.startsWith("//")) destino = "/"; // solo rutas del propio Hub
  const state = azar(), nonce = azar(), mail = !!url.searchParams.get("mail");   // mail=1: además, permiso para enviar mails desde Outlook
  const otra = !!url.searchParams.get("cuenta"), yo = otra ? null : await cuentaRecordada(req);   // la cuenta con la que entró la última vez
  res.setHeader("Cache-Control", "no-store");
  if (url.searchParams.get("rapido") && yo && yo.prov === "ms" && !mail) {
    const cookies = await entrarRapido(yo).catch((e) => { console.error("entrar rapido", e); return null; });
    if (cookies) { res.setHeader("Set-Cookie", cookies); res.writeHead(302, { Location: destino }); return res.end(); }
  }
  if (url.searchParams.get("prov") === "google") {
    if (!hayGoogle()) { res.writeHead(302, { Location: "/api/auth/ingresar" }); return res.end(); }
    const g = new URLSearchParams({ client_id: GOOGLE.id, response_type: "code", redirect_uri: origen(req) + "/api/auth/callback", scope: "openid email profile", state, nonce });
    if (yo && yo.prov === "google") g.set("login_hint", yo.email); else g.set("prompt", "select_account");
    res.setHeader("Set-Cookie", cookie(ESTADO, await firmar({ state, nonce, destino, prov: "google", exp: Date.now() / 1000 + 600 }), 600));
    res.writeHead(302, { Location: `https://accounts.google.com/o/oauth2/v2/auth?${g}` });
    return res.end();
  }
  const params = new URLSearchParams({
    client_id: CFG.clientId, response_type: "code", response_mode: "query",
    redirect_uri: origen(req) + "/api/auth/callback", scope: mail ? SCOPE_MAIL : "openid profile email",
    state, nonce,
  });
  if (!url.searchParams.get("fa") && CFG.loginTenant === CFG.tenantId) params.set("domain_hint", CFG.dominio);   // con FAs habilitados por Microsoft, sin atajo a Neix
  if (otra) params.set("prompt", "select_account"); // elegir otra cuenta
  else if (yo && yo.prov === "ms") params.set("login_hint", yo.email);   // su cuenta ya cargada, sin elegirla
  res.setHeader("Set-Cookie", cookie(ESTADO, await firmar({ state, nonce, destino, mail, exp: Date.now() / 1000 + 600 }), 600));
  res.writeHead(302, { Location: `https://login.microsoftonline.com/${CFG.loginTenant}/oauth2/v2.0/authorize?${params}` });
  res.end();
}
