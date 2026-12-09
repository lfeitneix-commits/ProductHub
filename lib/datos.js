// Base de datos de Gestión. Dos opciones, según lo que esté conectado en Vercel:
//   - Vercel Blob (plan gratis): archivos privados datos/estado.json (fichas, validaciones, registro de cambios) y datos/notas.json.
//     Variables: BLOB_STORE_ID (sistema nuevo de Vercel) o BLOB_READ_WRITE_TOKEN.
//   - Upstash Redis (opcional): KV_REST_API_URL + KV_REST_API_TOKEN (o UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN).
import { put, get, BlobPreconditionFailedError } from "@vercel/blob";
import { SESION, verificar, leerCookie, esEditor, puedeEntrar, CFG } from "./auth.js";

/* ── Quién llama ── */
export async function quien(req) {
  const s = await verificar(leerCookie(req.headers.cookie, SESION));
  if (!puedeEntrar(s)) return null;
  const fa = s.rol === "fa", dueno = !fa && esEditor(s.email);
  if (fa && !(await faVigente(s.email))) return null;   // FA dado de baja en Gestión: pierde el acceso en minutos, sin esperar a que venza la sesión
  const extra = !fa && !dueno ? (await leerEditores().catch(() => [])).includes(String(s.email || "").toLowerCase()) : false;
  return { email: s.email, nombre: s.nombre || "", editor: dueno || extra, dueno, rol: fa ? "fa" : "neix", sid: s.sid || String(s.exp) };
}

/* ── FAs vigentes: la lista de Gestión (config/fas), guardada 2 minutos para no leer Blob en cada pedido ── */
let cacheFA = { t: 0, s: null };
export async function faVigente(mail, fresco) {
  if (!hayBase()) return true;
  mail = String(mail || "").trim().toLowerCase();
  if (!cacheFA.s || Date.now() - cacheFA.t > (fresco ? 5000 : 120000)) {
    try {
      const t = await leerTodo(false), l = ((t.config && t.config.fas) || {}).lista || [];
      cacheFA = { t: Date.now(), s: new Set(l.map((x) => String((x && x.mail) || "").trim().toLowerCase()).filter(Boolean)) };
    } catch (e) { console.error("faVigente", e); if (!cacheFA.s) return true; }   // si Blob falla un momento, no se echa a nadie
  }
  if (cacheFA.s.has(mail)) return true;
  return fresco ? false : faVigente(mail, true);   // no está en la lista guardada: se relee (un alta recién hecha entra al instante)
}

/* ── Editores sumados desde Gestión (además de los dueños de EDITORES en Vercel) ── */
const EDITORES_F = "datos/editores.json";
let cacheEd = { t: 0, l: [] };
export async function leerEditores(fresco) {
  if (!fresco && Date.now() - cacheEd.t < 300000) return cacheEd.l;   // 5 minutos: cuida las lecturas de Blob del plan gratis
  let l = [];
  if (hayRedis()) { const [v] = await rPipe([["GET", "hub:editores"]]); try { l = JSON.parse(v || "[]"); } catch { l = []; } }
  else if (hayArchivos()) l = (await leerJSON(EDITORES_F, [])).data;
  cacheEd = { t: Date.now(), l: Array.isArray(l) ? l.map((m) => String(m).toLowerCase()) : [] };
  return cacheEd.l;
}
export async function guardarEditores(l) {
  const limpio = [...new Set((l || []).map((m) => String(m || "").trim().toLowerCase()).filter((m) => m.endsWith("@" + CFG.dominio) && /^[^\s@]+@[^\s@]+$/.test(m)))].slice(0, 50);
  if (hayRedis()) await rPipe([["SET", "hub:editores", JSON.stringify(limpio)]]);
  else await put(EDITORES_F, JSON.stringify(limpio), { access: "private", contentType: "application/json", addRandomSuffix: false, allowOverwrite: true });
  cacheEd = { t: Date.now(), l: limpio };
  return limpio;
}
/* ── Permiso de envío por Outlook: el token de Microsoft (cifrado) queda guardado en el servidor, por asesor.
   Así no se pierde al cerrar sesión, al día siguiente ni en otra computadora: se habilita una sola vez. ── */
const hashMail = async (m) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("mail|" + String(m || "").toLowerCase())))).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
export async function guardarPermisoMail(email, sobre) {
  if (!hayBase()) return;
  const h = await hashMail(email);
  if (hayRedis()) await rPipe([sobre ? ["SET", "hub:mail:" + h, sobre] : ["DEL", "hub:mail:" + h]]);
  else await put("datos/mail/" + h + ".json", JSON.stringify(sobre ? { sobre } : {}), { access: "private", contentType: "application/json", addRandomSuffix: false, allowOverwrite: true });
}
export async function leerPermisoMail(email) {
  if (!hayBase()) return null;
  const h = await hashMail(email);
  if (hayRedis()) { const [v] = await rPipe([["GET", "hub:mail:" + h]]); return v || null; }
  return (await leerJSON("datos/mail/" + h + ".json", {})).data.sobre || null;
}
export const idValido = (id) => /^[a-z0-9][a-z0-9-]{0,79}$/.test(String(id || ""));
export const hayArchivos = () => !!(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);

/* ── Redis (si está conectado) ── */
const RURL = () => process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "";
const RTOK = () => process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "";
const hayRedis = () => !!(RURL() && RTOK());
async function rLlamar(ruta, cuerpo) {
  const r = await fetch(RURL() + ruta, { method: "POST", headers: { Authorization: "Bearer " + RTOK(), "Content-Type": "application/json" }, body: JSON.stringify(cuerpo) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error("Redis: " + (j.error || r.status));
  return j;
}
const rPipe = async (cmds) => (await rLlamar("/pipeline", cmds)).map((x) => { if (x.error) throw new Error("Redis: " + x.error); return x.result; });
const deHash = (arr) => { const o = {}; for (let i = 0; i + 1 < (arr || []).length; i += 2) { try { o[arr[i]] = JSON.parse(arr[i + 1]); } catch {} } return o; };
const RK = { fichas: "hub:fichas", validaciones: "hub:validaciones", config: "hub:config", notas: "hub:notas", cambios: "hub:cambios" };

/* ── Blob: JSON privados con escritura condicional (si otro editor guardó en el medio, se reintenta) ── */
const ESTADO = "datos/estado.json", NOTAS = "datos/notas.json";
async function leerJSON(ruta, vacio) {
  const r = await get(ruta, { access: "private", useCache: false }).catch((e) => { if (e && e.name === "BlobNotFoundError") return null; throw e; });
  if (!r || r.statusCode !== 200) return { data: vacio, etag: null };
  return { data: JSON.parse(await new Response(r.stream).text() || "null") || vacio, etag: r.blob.etag || null };
}
async function modificarJSON(ruta, vacio, cambiar) {
  // 1) Escritura condicional: si otro editor guardó en el medio, se vuelve a leer y se aplica el cambio sobre lo nuevo.
  // 2) Si la condición falla dos veces seguidas (Vercel puede informar la huella del archivo en otro formato),
  //    se guarda igual sobre la versión recién leída, que viene sin caché.
  for (let intento = 0; intento < 3; intento++) {
    const { data, etag } = await leerJSON(ruta, vacio);
    const nuevo = cambiar(data);
    const condicional = etag && intento < 2;
    try {
      await put(ruta, JSON.stringify(nuevo), { access: "private", contentType: "application/json", addRandomSuffix: false, allowOverwrite: true, ...(condicional ? { ifMatch: etag } : {}) });
      return;
    } catch (e) {
      if (!(e instanceof BlobPreconditionFailedError) || !condicional) throw e;
      console.warn("modificarJSON: la huella no coincidió, reintento", ruta, intento + 1);
    }
  }
}

/* ── Interfaz única para las funciones del Hub ── */
export const hayBase = () => hayRedis() || hayArchivos();
const COLS = { productos: "fichas", validaciones: "validaciones", config: "config" };
export const colValida = (c) => !!COLS[c];
export const CONFIG_EDITABLE = ["instructivos", "asesores", "fondos", "fas", "recomendaciones", "impuestos", "aforos", "simuladores"];
// FAs habilitados (Gestión > Equipo y contenido > FAs). Devuelve { nombre, mail } o null.
export async function buscarFA(mail) {
  if (!hayBase() || !mail) return null;
  const t = await leerTodo(false), l = ((t.config && t.config.fas) || {}).lista || [];
  return l.find((x) => String(x.mail || "").trim().toLowerCase() === String(mail).toLowerCase()) || null;
} // configuración general que se edita desde Gestión

export async function leerTodo(conNotas) {
  if (hayRedis()) {
    const cmds = [["HGETALL", RK.fichas], ["HGETALL", RK.validaciones], ["HGETALL", RK.config]];
    if (conNotas) cmds.push(["LRANGE", RK.notas, "0", "99"]);
    const [f, v, g, n] = await rPipe(cmds);
    const json = (arr) => (arr || []).map((x) => { try { return JSON.parse(x); } catch { return null; } }).filter(Boolean);
    const c = conNotas ? (await rPipe([["LRANGE", RK.cambios, "0", "299"]]))[0] : [];
    return { fichas: deHash(f), validaciones: deHash(v), config: deHash(g), notas: json(n), cambios: json(c) };
  }
  const [e, n] = await Promise.all([leerJSON(ESTADO, {}), conNotas ? leerJSON(NOTAS, []) : Promise.resolve({ data: [] })]);
  return { fichas: e.data.fichas || {}, validaciones: e.data.validaciones || {}, config: e.data.config || {}, notas: (n.data || []).slice(0, 100), cambios: conNotas ? (e.data.cambios || []) : [] };
}
export async function guardarDoc(col, id, data, email, nombre, que) {
  if (col === "config" && id === "fas") cacheFA.t = 0;
  const cambio = { fecha: new Date().toISOString(), quien: email, nombre: nombre || "", col, id, que: que || "" };
  if (hayRedis()) {
    await rPipe([["HSET", RK[COLS[col]], id, JSON.stringify(data)], ["LPUSH", RK.cambios, JSON.stringify(cambio)], ["LTRIM", RK.cambios, "0", "499"]]);
    return;
  }
  await modificarJSON(ESTADO, {}, (e) => {
    e.fichas = e.fichas || {}; e.validaciones = e.validaciones || {}; e.config = e.config || {};
    e[COLS[col]][id] = data;
    e.cambios = [cambio].concat(e.cambios || []).slice(0, 300);
    return e;
  });
}
export async function agregarNota(nota) {
  if (hayRedis()) { await rPipe([["LPUSH", RK.notas, JSON.stringify(nota)], ["LTRIM", RK.notas, "0", "299"]]); return; }
  await modificarJSON(NOTAS, [], (lista) => [nota].concat(Array.isArray(lista) ? lista : []).slice(0, 300));
}
/* Marca una nota como resuelta (o la reabre). Queda quién la resolvió y cuándo. */
export async function resolverNota(id, resuelta, email, nombre) {
  const marca = resuelta ? { fecha: new Date().toISOString(), quien: email, nombre: nombre || "" } : null;
  const aplicar = (n) => { if (!n || n.id !== id) return n; const c = Object.assign({}, n); if (marca) c.resuelta = marca; else delete c.resuelta; return c; };
  if (hayRedis()) {
    const [lista] = await rPipe([["LRANGE", RK.notas, "0", "299"]]);
    const nuevas = (lista || []).map((x) => { try { return JSON.stringify(aplicar(JSON.parse(x))); } catch { return x; } });
    await rPipe([["DEL", RK.notas]].concat(nuevas.length ? [["RPUSH", RK.notas, ...nuevas]] : []));
    return;
  }
  await modificarJSON(NOTAS, [], (lista) => (Array.isArray(lista) ? lista : []).map(aplicar));
}

/* ── Uso del Hub (para Marketing): cuántas veces se vio cada ficha, su one pager, se envió o se sumó a una propuesta ──
   datos/uso.json = { "2026-11": { "<producto>": { v, o, e, p } } }. Solo totales por mes, sin datos de quién.
   El navegador junta los eventos y los manda una vez por día, para no gastar escrituras del plan gratis. */
const USO = "datos/uso.json", USO_CLAVES = ["v", "o", "e", "p"];
export async function leerUso() {
  if (!hayArchivos()) return {};
  return (await leerJSON(USO, {})).data || {};
}
export async function sumarUso(eventos) {
  const mes = new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" }).slice(0, 7);
  await modificarJSON(USO, {}, (u) => {
    u = u && typeof u === "object" ? u : {};
    const m = (u[mes] = u[mes] || {});
    for (const [id, c] of Object.entries(eventos)) {
      const d = (m[id] = m[id] || {});
      USO_CLAVES.forEach((k) => { const n = Math.min(500, Math.max(0, Math.floor(+c[k] || 0))); if (n) d[k] = (d[k] || 0) + n; });
    }
    const meses = Object.keys(u).sort(); while (meses.length > 13) delete u[meses.shift()]; // un año de historia
    return u;
  });
}

