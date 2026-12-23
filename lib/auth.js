// Acceso al Hub con la cuenta de Microsoft de Neix (Microsoft Entra ID).
// Lo usan middleware.js (controla cada pedido) y api/auth/* (inicio y cierre de sesión).
//
// Variables de entorno en Vercel (Settings › Environment Variables):
//   AZURE_CLIENT_SECRET  secreto de la aplicación "Hub de Productos Neix" (obligatorio)
//   SESSION_SECRET       texto largo al azar para firmar la sesión (obligatorio)
//   HABILITADOS          mails que pueden entrar, separados por coma (opcional; vacío = toda cuenta @neix.com.ar)
//   EDITORES             mails que ven Gestión y editan, separados por coma
//   AZURE_CLIENT_ID / AZURE_TENANT_ID  (opcionales: por defecto, los de la aplicación ya registrada)

export const CFG = {
  clientId: process.env.AZURE_CLIENT_ID || "f937d6ea-cd12-4888-9eda-ef8d945f7599",
  tenantId: process.env.AZURE_TENANT_ID || "a719c112-0ddd-4fd9-9dc4-a92568a689c5",
  clientSecret: process.env.AZURE_CLIENT_SECRET || "",
  sessionSecret: process.env.SESSION_SECRET || "",
  dominio: (process.env.DOMINIO || "neix.com.ar").toLowerCase(),
  // Para que los FAs entren con su cuenta de Microsoft (Hotmail u otra empresa): en Entra, la app tiene que aceptar
  // "cuentas de cualquier organización y cuentas personales" y acá AZURE_LOGIN_TENANT=common. Si no, solo cuentas de Neix.
  loginTenant: process.env.AZURE_LOGIN_TENANT || process.env.AZURE_TENANT_ID || "a719c112-0ddd-4fd9-9dc4-a92568a689c5",
};
// Ingreso con Google (FAs con Gmail o mail de empresa en Google): credencial OAuth de Google Cloud.
export const GOOGLE = { id: process.env.GOOGLE_CLIENT_ID || "", secret: process.env.GOOGLE_CLIENT_SECRET || "" };
export const hayGoogle = () => !!(GOOGLE.id && GOOGLE.secret);
export const SESION = "neix_sesion";
export const ESTADO = "neix_login";
// Última cuenta con la que se entró al Hub: al volver a entrar se va directo a Microsoft (o Google) con esa cuenta,
// sin pantalla intermedia ni elegir la cuenta. Es solo una pista: el ingreso lo sigue validando Microsoft o Google.
export const CUENTA = "neix_cuenta";
export const DIAS_CUENTA = 365;
export const DIAS_SESION = 90;   // permiso de envío por mail (la sesión del Hub vence todos los días)
// La sesión dura hasta las 4 de la mañana (hora de Argentina) siguiente: hay que entrar una vez por día.
export function segundosHastaFinDelDia(ahora = Date.now()) {
  const d = new Date(ahora), fin = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 7);   // 04:00 ART = 07:00 UTC
  const vence = fin > ahora + 600000 ? fin : fin + 86400000;   // si faltan menos de 10 minutos, hasta el día siguiente
  return Math.floor((vence - ahora) / 1000);
}

const lista = (v) => String(v || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
export const habilitado = (mail) => {
  mail = String(mail || "").toLowerCase();
  if (!mail.endsWith("@" + CFG.dominio)) return false;
  const h = lista(process.env.HABILITADOS);
  return !h.length || h.includes(mail);
};
// Sesión válida para entrar: cuenta de Neix habilitada, o FA de la lista de Gestión (se revisa al iniciar sesión y queda en la sesión).
export const puedeEntrar = (s) => !!s && (s.rol === "fa" || habilitado(s.email));
export const esEditor = (mail) => lista(process.env.EDITORES).includes(String(mail || "").toLowerCase());
// Dueños del Hub: los mails de EDITORES (Vercel). Son los únicos que suman o sacan editores desde Gestión.
export const duenos = () => lista(process.env.EDITORES);

/* ── Firma HMAC-SHA256 (Web Crypto: funciona en el middleware y en las funciones) ── */
const enc = new TextEncoder();
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const desdeB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
let claveCache = null;
const clave = () => claveCache || (claveCache = crypto.subtle.importKey("raw", enc.encode(CFG.sessionSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]));

export async function firmar(datos) {
  const cuerpo = b64url(enc.encode(JSON.stringify(datos)));
  const firma = b64url(await crypto.subtle.sign("HMAC", await clave(), enc.encode(cuerpo)));
  return cuerpo + "." + firma;
}
export async function verificar(token) {
  if (!token || !CFG.sessionSecret) return null;
  const [cuerpo, firma] = String(token).split(".");
  if (!cuerpo || !firma) return null;
  try {
    const ok = await crypto.subtle.verify("HMAC", await clave(), desdeB64url(firma), enc.encode(cuerpo));
    if (!ok) return null;
    const datos = JSON.parse(new TextDecoder().decode(desdeB64url(cuerpo)));
    const ahora = Date.now() / 1000;
    if (!datos.exp || datos.exp <= ahora) return null;
    if (datos.email && (!datos.sid || datos.exp - ahora > 26 * 3600)) return null;   // sesiones viejas de 90 días: piden entrar de nuevo
    return datos;
  } catch { return null; }
}
export const decodificarJWT = (jwt) => JSON.parse(new TextDecoder().decode(desdeB64url(String(jwt).split(".")[1] || "")));
export const azar = () => b64url(crypto.getRandomValues(new Uint8Array(24)));

/* ── Cookies ── */
export function leerCookie(header, nombre) {
  const m = String(header || "").split(/;\s*/).find((c) => c.startsWith(nombre + "="));
  return m ? decodeURIComponent(m.slice(nombre.length + 1)) : "";
}
export const cookie = (nombre, valor, segundos) =>
  `${nombre}=${encodeURIComponent(valor)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${segundos}`;

/* ── Dirección pública del Hub (detrás del proxy de Vercel) ── */
export const origen = (req) => `https://${req.headers["x-forwarded-host"] || req.headers.host}`;

/* ── Envío de mails desde la casilla del asesor (Microsoft Graph, permiso Mail.Send) ──
   El permiso se pide aparte (/api/auth/login?mail=1), así el ingreso normal no cambia.
   El token para renovar el acceso queda cifrado (AES-GCM, clave derivada de SESSION_SECRET) en la cookie neix_mail. */
export const MAIL = "neix_mail";
// La cookie lleva el token si entra (los navegadores descartan cookies de más de 4 KB); si no, solo la marca de "habilitado".
export const cookieMail = async (email, rt) => { const c = await cifrar({ rt, email }); return cookie(MAIL, c.length < 3500 ? c : await cifrar({ email, s: 1 }), 90 * 86400); };
export const SCOPE_MAIL = "openid profile email offline_access https://graph.microsoft.com/Mail.Send";
let claveAES = null;
const aes = () => claveAES || (claveAES = crypto.subtle.digest("SHA-256", enc.encode("neix-mail|" + CFG.sessionSecret)).then((h) => crypto.subtle.importKey("raw", h, "AES-GCM", false, ["encrypt", "decrypt"])));
export async function cifrar(datos) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const c = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aes(), enc.encode(JSON.stringify(datos)));
  return b64url(iv) + "." + b64url(c);
}
// Cuenta recordada: cifrada, para que nadie pueda escribir otra cuenta en la cookie.
export const cookieCuenta = async (email, prov) => cookie(CUENTA, await cifrar({ cuenta: email, prov }), DIAS_CUENTA * 86400);
export const cuentaRecordada = async (req) => {
  const c = await descifrar(leerCookie(req.headers.cookie, CUENTA));
  return c && c.cuenta && ["ms", "google"].includes(c.prov) ? { email: c.cuenta, prov: c.prov } : null;
};
export async function descifrar(token) {
  if (!token || !CFG.sessionSecret) return null;
  try {
    const [iv, c] = String(token).split(".");
    const p = await crypto.subtle.decrypt({ name: "AES-GCM", iv: desdeB64url(iv) }, await aes(), desdeB64url(c));
    return JSON.parse(new TextDecoder().decode(p));
  } catch { return null; }
}
