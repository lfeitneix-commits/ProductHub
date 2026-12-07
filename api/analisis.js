// Función de Vercel: POST /api/analisis
// También: POST { accion: "ficha", pdf (base64), nombre, impuestos: [[id, nombre]] }  lee un one pager oficial y propone
// los campos de la ficha (Gestión > editor > One pager > "Completar la ficha con el one pager").
// También: POST { accion: "tarjeta", pdf, nombre }  para fichas con varios one pagers (Bonos): propone la tarjeta de ese one pager
// (título, etiqueta, descripción, datos clave y aclaración).
// También: POST { accion: "reco", pdf }  lee las láminas de carteras de la Semanal Neix y propone las recomendaciones
// por perfil (solo bonos y ONs), para revisar en Gestión › Recomendaciones antes de guardar.
// Recibe los datos del cliente que arma el Hub (datosIA en public/index.html) y devuelve el análisis
// con la misma forma que la simulación: { resumen, metricas, asignacion, diagnostico, rotaciones, estrategia, proximo_paso }.
//
// Requiere la variable de entorno ANTHROPIC_API_KEY en Vercel (Settings › Environment Variables).
// Para activarla en el Hub: public/js/ia-config.js -> modo: "api".
import Anthropic from "@anthropic-ai/sdk";

const client = new Anthropic(); // lee ANTHROPIC_API_KEY del entorno

const str = { type: "string" };
const obj = (properties) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const SCHEMA = obj({
  resumen: { type: "string", description: "Dos o tres oraciones con números: tamaño, riesgo, dolarización, exposición a Argentina y la jugada principal." },
  metricas: obj({
    riesgo_ponderado: { type: "number" }, riesgo_objetivo: { type: "number" }, dolarizacion_pct: { type: "number" },
    riesgo_argentino_pct: { type: "number" }, liquidez_inmediata_pct: { type: "number" }, posiciones_efectivas: { type: "number" },
  }),
  asignacion: { type: "array", items: obj({ clase: str, actual_pct: { type: "number" }, modelo_pct: { type: "number" }, propuesto_pct: { type: "number" } }) },
  diagnostico: { type: "array", items: obj({ titulo: str, detalle: str, nivel: { type: "string", enum: ["ok", "alerta", "oportunidad"] } }) },
  rotaciones: { type: "array", items: obj({
    desde: { type: "string", description: "activo de la tenencia que se vende o reduce" },
    hacia_producto_id: { type: "string", description: "id exacto de un producto del catálogo" },
    monto_usd: { type: "number" }, motivo: str, impacto: str,
  }) },
  estrategia: { type: "array", items: obj({
    producto_id: { type: "string", description: "id exacto de un producto del catálogo" },
    prioridad: { type: "integer" }, por_que: str,
    argumento: { type: "string", description: "frase para decirle al cliente, en segunda persona" },
  }) },
  proximo_paso: str,
});

const SYSTEM = `Sos un estratega senior de inversiones de Neix, una ALyC argentina, y preparás el análisis de un cliente para un asesor financiero con experiencia comercial. El asesor sabe vender: necesita un análisis técnico sólido y accionable, no generalidades.

Los asesores tienen años de experiencia: no les expliques cómo vender ni les sugieras preguntas u objeciones; dales el análisis técnico.

Te pasan la tenencia (con tipo y clase de activo), métricas ya calculadas, la cartera modelo que corresponde (por perfil o de tesorería si es empresa), lo que busca, su situación y el catálogo de productos de Neix con su pitch.

Entregá:
- resumen: la foto con números y la jugada principal.
- metricas: devolvé las que te pasan (podés corregirlas si ves un error).
- diagnostico (3 a 5 puntos): riesgo ponderado contra el perfil, concentración por emisor y por activo, exposición a riesgo argentino (soberano, corporativo, pesos), moneda (MEP, cable, pesos), liquidez ociosa, duration o plazos si se infieren, coherencia con lo que busca.
- rotaciones (hasta 3): de un activo concreto de la tenencia a un producto del catálogo, con monto en USD redondeado a 5.000, el motivo técnico y el impacto en la cartera. Priorizá bajar concentración y acercarse a la cartera modelo sin cambiar el perfil. Si busca preservar dólares, no rotes dólares a pesos. Si es empresa, cuidá la liquidez operativa.
- asignacion: por clase de activo, hoy, con las rotaciones aplicadas y el modelo.
- estrategia (2 a 4 productos del catálogo, id exacto, ordenados): por qué para este cliente y un argumento de venta en segunda persona.
- proximo_paso: la acción concreta para esta semana.

Español rioplatense, directo, con números. No inventes rendimientos ni precios que no estén en los datos. Es material interno para el asesor, no una recomendación al cliente.`;

/* ── Completar una ficha a partir del one pager oficial ── */
const FICHA_MODELO = "claude-sonnet-5-5";
const par = obj({ titulo: str, texto: str });
const lista = { type: "array", items: str };
const fichaSchema = (imps) => obj({
  titular: { type: "string", description: "qué le resuelve al cliente, en una frase" }, bajada: { type: "string", description: "una o dos oraciones que lo explican" },
  queEs: str, paraQuien: str, enNeix: { type: "string", description: "qué hace Neix en este producto" },
  beneficios: { type: "array", items: par }, comoFunciona: lista, aTener: { type: "array", items: str, description: "lo que el cliente tiene que saber: riesgos, costos, condiciones" },
  ficha: obj({ moneda: str, plazo: str, riesgo: str, minimo: str, liquidez: str, mercado: { type: "string", description: "dónde opera" } }),
  riesgoNivel: { type: "integer", description: "1 muy bajo, 2 bajo, 3 medio, 4 medio alto, 5 alto; 0 si no se puede saber o es un servicio" },
  unidades: { type: "array", items: { type: "string", enum: ["Banca Corporativa", "Banca Privada", "Financial Advisors", "Mercado de Capitales"] } },
  ventajas: { type: "array", items: par, description: "por qué ofrecerlo, para el asesor" },
  perfiles: lista, senales: { type: "array", items: str, description: "situaciones del cliente en las que aparece la oportunidad" },
  preguntas: { type: "array", items: str, description: "qué preguntarle al cliente para ver si le sirve" }, operativa: { type: "array", items: str, description: "paso a paso operativo, solo si el PDF lo dice" },
  impuestos: { type: "array", items: imps.length ? { type: "string", enum: imps } : str, description: "instrumentos del cuadro impositivo que aplican al producto" },
});
const FICHA_SYSTEM = `Leés el one pager oficial de un producto de Neix S.A. (ALyC argentina) y completás su ficha para el Hub de Productos.
- Para el cliente (titular, bajada, queEs, paraQuien, enNeix, beneficios, comoFunciona, aTener, ficha): solo lo que dice el PDF, con sus palabras cuando se pueda. Si un dato no está, dejalo vacío ("" o lista vacía). No inventes tasas, montos, plazos ni condiciones.
- Para el asesor (ventajas, perfiles, senales, preguntas): podés inferirlas del contenido del PDF, cortas y concretas. Operativa: solo si el PDF la describe.
- unidades: las áreas de Neix a las que apunta el producto (Banca Corporativa para empresas, Banca Privada para individuos, Financial Advisors, Mercado de Capitales para la Mesa), según lo que diga el PDF.
- impuestos: los instrumentos del cuadro impositivo que corresponden al producto; si no corresponde ninguno, lista vacía.
- Español rioplatense, en segunda persona (vos) para lo del cliente. Frases breves.`;
async function completarFicha(datos, res) {
  const pdf = String(datos.pdf || "");
  if (!/^[A-Za-z0-9+/=]{1000,}$/.test(pdf)) return res.status(400).json({ error: "Falta el PDF del one pager" });
  if (pdf.length > 4200000) return res.status(413).json({ error: "El PDF es muy pesado para leerlo (más de 3 MB)" });
  const imps = (Array.isArray(datos.impuestos) ? datos.impuestos : []).filter((x) => Array.isArray(x) && x[0]).slice(0, 60);
  try {
    const r = await client.beta.messages.create({
      model: FICHA_MODELO, max_tokens: 8000,
      betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
      output_config: { effort: "medium", format: { type: "json_schema", schema: fichaSchema(imps.map((x) => String(x[0]))) } },
      system: FICHA_SYSTEM,
      messages: [{ role: "user", content: [
        { type: "document", source: { type: "base64", media_type: "application/pdf", data: pdf } },
        { type: "text", text: `Producto: ${String(datos.nombre || "").slice(0, 120)}\nInstrumentos del cuadro impositivo (id: nombre):\n${imps.map((x) => `${x[0]}: ${String(x[1] || "").slice(0, 120)}`).join("\n")}\n\nCompletá la ficha con lo que dice este one pager.` },
      ] }],
    });
    if (r.stop_reason === "refusal") return res.status(422).json({ error: "No pudimos leer este PDF" });
    const t = (r.content.find((b) => b.type === "text") || {}).text || "";
    return res.status(200).json({ ficha: JSON.parse(t) });
  } catch (error) {
    if (error instanceof Anthropic.RateLimitError) return res.status(429).json({ error: "Muchas consultas juntas. Probá en un minuto." });
    if (error instanceof Anthropic.AuthenticationError) return res.status(500).json({ error: "La clave de Anthropic no es válida" });
    if (error instanceof Anthropic.APIError) return res.status(502).json({ error: `No pudimos leer el PDF (error ${error.status} de la API)` });
    console.error(error);
    return res.status(500).json({ error: "No pudimos leer el PDF" });
  }
}

/* ── Tarjeta de un one pager, en fichas con varios (Bonos) ── */
const TARJETA_SCHEMA = obj({
  titulo: { type: "string", description: "nombre del producto tal como figura en el one pager" },
  etiqueta: { type: "string", description: "rubro y área, ej.: Renta fija pública · Banca Privada" },
  descripcion: { type: "string", description: "dos a cuatro oraciones: qué es, cómo funciona, para qué sirve o para quién" },
  datos: { type: "array", items: obj({ dato: str, valor: str }), description: "hasta 4 datos clave del recuadro superior del one pager (moneda, plazo, riesgo, mercado, liquidación, referencia...)" },
  aclaracion: { type: "string", description: "advertencia o riesgo que el one pager destaca; vacío si no hay" },
});
const TARJETA_SYSTEM = `Leés un one pager oficial de Neix S.A. (ALyC argentina) y armás la tarjeta que lo resume dentro de una ficha que agrupa varios one pagers.
- Solo lo que dice el PDF, con sus palabras cuando se pueda. No inventes tasas, montos, plazos ni condiciones. Si un dato no está, dejalo vacío.
- Datos clave: los del recuadro de arriba del one pager (hasta 4), con el valor corto.
- Español rioplatense, frases breves, en tercera persona (es una descripción del producto).`;
async function completarTarjeta(datos, res) {
  const pdf = String(datos.pdf || "");
  if (!/^[A-Za-z0-9+/=]{1000,}$/.test(pdf)) return res.status(400).json({ error: "Falta el PDF del one pager" });
  if (pdf.length > 4200000) return res.status(413).json({ error: "El PDF es muy pesado para leerlo (más de 3 MB)" });
  try {
    const r = await client.beta.messages.create({
      model: FICHA_MODELO, max_tokens: 3000,
      betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
      output_config: { effort: "low", format: { type: "json_schema", schema: TARJETA_SCHEMA } },
      system: TARJETA_SYSTEM,
      messages: [{ role: "user", content: [
        { type: "document", source: { type: "base64", media_type: "application/pdf", data: pdf } },
        { type: "text", text: `Ficha: ${String(datos.nombre || "").slice(0, 120)}\n\nArmá la tarjeta de este one pager.` },
      ] }],
    });
    if (r.stop_reason === "refusal") return res.status(422).json({ error: "No pudimos leer este PDF" });
    const t = (r.content.find((b) => b.type === "text") || {}).text || "";
    return res.status(200).json({ tarjeta: JSON.parse(t) });
  } catch (error) {
    if (error instanceof Anthropic.RateLimitError) return res.status(429).json({ error: "Muchas consultas juntas. Probá en un minuto." });
    if (error instanceof Anthropic.AuthenticationError) return res.status(500).json({ error: "La clave de Anthropic no es válida" });
    if (error instanceof Anthropic.APIError) return res.status(502).json({ error: `No pudimos leer el PDF (error ${error.status} de la API)` });
    console.error(error);
    return res.status(500).json({ error: "No pudimos leer el PDF" });
  }
}

/* ── Recomendaciones de la Mesa: carteras por perfil de la Semanal Neix ── */
const RECO_SECCIONES = ["Bonos soberanos, CER y dólar linked", "ONs y créditos corporativos"];
const RECO_FILA = obj({
  seccion: { type: "string", enum: RECO_SECCIONES },
  ticker: str, desc: { type: "string", description: "descripción del título tal como figura" },
  tipo: { type: "string", enum: ["Bono", "Obligación negociable simple"] },
  ars: { type: "string", description: "monto en pesos tal como figura (ej.: 153.500.000); vacío si no está" },
  usd: { type: "string", description: "monto en dólares tal como figura (ej.: 100.000); vacío si no está" },
  tir: { type: "string", description: "TIR tal como figura (ej.: 2.86%); vacío si no está" },
  dur: { type: "string", description: "duration tal como figura (ej.: 0.93); vacío si no está" },
});
const RECO_SCHEMA = obj({
  fecha: { type: "string", description: "fecha de la Semanal en formato AAAA-MM-DD si aparece; vacío si no" },
  conservador: { type: "array", items: RECO_FILA }, moderado: { type: "array", items: RECO_FILA }, agresivo: { type: "array", items: RECO_FILA },
});
const RECO_SYSTEM = `Leés las láminas de carteras de la Semanal Neix (presentación semanal de la Mesa de Neix S.A., ALyC argentina). Hay una cartera por perfil de inversor: conservador, moderado y agresivo.
- Pasá a cada perfil SOLO los bonos (soberanos, provinciales, CER, dólar linked, Bopreal) y las obligaciones negociables. Dejá afuera letras (LECAP, LETES, BONCAP cortos que figuren como letras, cualquier título que la lámina llame letra), acciones, CEDEARs, fondos, cauciones y efectivo.
- Copiá ticker, descripción, montos, TIR y duration tal como figuran, con el mismo formato. No calcules ni inventes nada: si un dato no está, dejalo vacío.
- seccion: "Bonos soberanos, CER y dólar linked" para bonos; "ONs y créditos corporativos" para obligaciones negociables. tipo: "Bono" u "Obligación negociable simple".
- Si una lámina no dice a qué perfil corresponde, usá el orden conservador, moderado, agresivo.`;
async function leerReco(datos, res) {
  const pdf = String(datos.pdf || "");
  if (!/^[A-Za-z0-9+/=]{1000,}$/.test(pdf)) return res.status(400).json({ error: "Falta el PDF de la Semanal" });
  if (pdf.length > 4200000) return res.status(413).json({ error: "Las láminas pesan demasiado para leerlas (más de 3 MB)" });
  try {
    const r = await client.beta.messages.create({
      model: FICHA_MODELO, max_tokens: 8000,
      betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
      output_config: { effort: "medium", format: { type: "json_schema", schema: RECO_SCHEMA } },
      system: RECO_SYSTEM,
      messages: [{ role: "user", content: [
        { type: "document", source: { type: "base64", media_type: "application/pdf", data: pdf } },
        { type: "text", text: "Armá las recomendaciones de bonos y ONs para cada perfil." },
      ] }],
    });
    if (r.stop_reason === "refusal") return res.status(422).json({ error: "No pudimos leer este PDF" });
    if (r.stop_reason === "max_tokens") return res.status(502).json({ error: "La respuesta quedó incompleta. Probá de nuevo." });
    const t = (r.content.find((b) => b.type === "text") || {}).text || "";
    return res.status(200).json({ reco: JSON.parse(t) });
  } catch (error) {
    if (error instanceof Anthropic.RateLimitError) return res.status(429).json({ error: "Muchas consultas juntas. Probá en un minuto." });
    if (error instanceof Anthropic.AuthenticationError) return res.status(500).json({ error: "La clave de Anthropic no es válida" });
    if (error instanceof Anthropic.APIError) return res.status(502).json({ error: `No pudimos leer el PDF (error ${error.status} de la API)` });
    console.error(error);
    return res.status(500).json({ error: "No pudimos leer el PDF" });
  }
}

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ error: "Usá POST" }); }
  const datos = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
  if (datos.accion === "ficha") {
    if (!process.env.ANTHROPIC_API_KEY) return res.status(503).json({ error: "Falta la clave de Anthropic en Vercel (ANTHROPIC_API_KEY)" });
    return completarFicha(datos, res);
  }
  if (datos.accion === "reco") {
    if (!process.env.ANTHROPIC_API_KEY) return res.status(503).json({ error: "Falta la clave de Anthropic en Vercel (ANTHROPIC_API_KEY)" });
    return leerReco(datos, res);
  }
  if (datos.accion === "tarjeta") {
    if (!process.env.ANTHROPIC_API_KEY) return res.status(503).json({ error: "Falta la clave de Anthropic en Vercel (ANTHROPIC_API_KEY)" });
    return completarTarjeta(datos, res);
  }
  if (!datos.cliente || !Array.isArray(datos.catalogo)) return res.status(400).json({ error: "Faltan datos del cliente o el catálogo" });
  if (!process.env.ANTHROPIC_API_KEY) return res.status(500).json({ error: "Falta ANTHROPIC_API_KEY en Vercel" });

  try {
    const response = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      // Si el modelo declina por seguridad, la API reintenta sola con el modelo de respaldo recomendado.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "high", format: { type: "json_schema", schema: SCHEMA } },
      system: SYSTEM,
      messages: [{ role: "user", content: "Datos del cliente y catálogo de productos de Neix (JSON):\n" + JSON.stringify(datos) }],
    });

    if (response.stop_reason === "refusal") return res.status(422).json({ error: "El modelo no pudo hacer este análisis" });
    if (response.stop_reason === "max_tokens") return res.status(502).json({ error: "La respuesta quedó incompleta" });
    const texto = response.content.filter((b) => b.type === "text").map((b) => b.text).join("");
    const analisis = JSON.parse(texto);

    // Solo productos que existen en el catálogo.
    const ids = new Set(datos.catalogo.map((p) => p.id));
    analisis.estrategia = analisis.estrategia.filter((e) => ids.has(e.producto_id));
    analisis.rotaciones = analisis.rotaciones.filter((r) => ids.has(r.hacia_producto_id));
    return res.status(200).json(analisis);
  } catch (error) {
    if (error instanceof Anthropic.RateLimitError) return res.status(429).json({ error: "Muchas consultas juntas. Probá en un minuto." });
    if (error instanceof Anthropic.AuthenticationError) return res.status(500).json({ error: "La clave de Anthropic no es válida" });
    if (error instanceof Anthropic.APIError) return res.status(502).json({ error: `Error de la API (${error.status})` });
    if (error instanceof SyntaxError) return res.status(502).json({ error: "La respuesta no tuvo el formato esperado" });
    console.error(error);
    return res.status(500).json({ error: "Error inesperado" });
  }
}
