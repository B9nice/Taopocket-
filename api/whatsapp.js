// TaoPocket Twilio TwiML webhook route (kept for a future Twilio webhook
// configuration). Applies commands to the same shared live testnet-miner state
// as Telegram, Meta WhatsApp, Twilio polling, and the dashboard.

import { commandOf, sharedCommand } from "./_miner.js";

function twiml(msg) {
  const esc = String(msg).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${esc}</Message></Response>`;
}

export default async function handler(req, res) {
  let body = req.body || {};
  if (typeof body === "string") body = Object.fromEntries(new URLSearchParams(body));
  const text = body.Body || req.query?.Body || "HELP";
  const command = commandOf(text) || "HELP";
  const { reply } = await sharedCommand(command, "twilio-whatsapp");
  res.setHeader("Content-Type", "text/xml");
  res.status(200).send(twiml(reply));
}
