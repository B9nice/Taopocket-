// TaoPocket Twilio TwiML webhook route.
// Commands are applied only after Twilio request-signature
// validation (X-Twilio-Signature, HMAC-SHA1 with the account auth
// token over the full URL + sorted POST params). Without a configured
// auth token, or with a bad signature, control fails closed.
import crypto from "node:crypto";
import { commandOf, sharedCommand } from "./_miner.js";

function twiml(msg) {
  const esc = String(msg).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${esc}</Message></Response>`;
}

export function twilioSignatureValid(req, params) {
  const token = String(process.env.TWILIO_AUTH_TOKEN || "").trim();
  const supplied = String(req.headers?.["x-twilio-signature"] || "").trim();
  if (!token || !supplied) return false;
  const proto = String(req.headers?.["x-forwarded-proto"] || "https").split(",")[0].trim();
  const host = String(req.headers?.host || "");
  const url = `${proto}://${host}${req.url || "/api/whatsapp"}`;
  let data = url;
  for (const key of Object.keys(params).sort()) data += key + String(params[key] ?? "");
  const expected = crypto.createHmac("sha1", token).update(data).digest("base64");
  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  let body = req.body || {};
  if (typeof body === "string") body = Object.fromEntries(new URLSearchParams(body));
  if (!body || typeof body !== "object") body = {};
  const params = { ...body };
  if (!twilioSignatureValid(req, params)) {
    res.setHeader("Content-Type", "text/xml");
    return res.status(403).send(twiml("TaoPocket: request signature could not be verified; no command was applied."));
  }
  const text = body.Body || req.query?.Body || "HELP";
  const command = commandOf(text) || "HELP";
  try {
    const { reply } = await sharedCommand(command, "twilio-whatsapp");
    res.setHeader("Content-Type", "text/xml");
    return res.status(200).send(twiml(reply));
  } catch (e) {
    console.error("twilio webhook command failed:", e?.code || "", e?.message || e);
    res.setHeader("Content-Type", "text/xml");
    return res.status(200).send(twiml("TaoPocket: miner state is unavailable right now, so that command was NOT applied. Please try STATUS again shortly."));
  }
}
