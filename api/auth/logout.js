// GET /api/auth/logout  ->  cierra solo la sesión del Hub (no la de Microsoft: Outlook y Teams siguen abiertos)
// y vuelve a la misma pantalla de entrada del Hub.
import { SESION, MAIL, cookie } from "../../lib/auth.js";

export default function handler(req, res) {
  res.setHeader("Set-Cookie", [cookie(SESION, "", 0), cookie(MAIL, "", 0)]);   // también el permiso de envío por mail
  res.setHeader("Cache-Control", "no-store");
  const baja = new URL(req.url, "https://x").searchParams.get("baja");   // ?baja=1: el FA fue dado de baja mientras usaba el Hub
  res.writeHead(302, { Location: "/api/auth/ingresar" + (baja ? "?baja=1" : "?salio=1") });   // tras Salir no vuelve a entrar solo
  res.end();
}
