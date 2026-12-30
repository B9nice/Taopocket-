// TaoPocket shared demo-miner state endpoint.
//
//   GET  /api/state                      -> current shared state
//   POST /api/state {command, source}    -> apply STATUS/RESTART/STOP/HELP
//                                           and return {state, reply}
//
// Telegram, Meta WhatsApp, Twilio poll/TwiML, and the dashboard all go
// through this endpoint, so STOP/RESTART on any surface is reflected on
// every other surface. Demo miner only — no keys, real TAO, or mainnet.
// Storage: KV REST if configured, otherwise warm-instance memory (see
// api/_miner.js for the honest limits).

import { COMMANDS, applyCommand, readState, replyForState, stateBackend } from "./_miner.js";

async function readJsonBody(req) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) return req.body;
  let raw = "";
  if (Buffer.isBuffer(req.body)) raw = req.body.toString("utf8");
  else if (typeof req.body === "string") raw = req.body;
  else {
    const chunks = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    raw = Buffer.concat(chunks).toString("utf8");
  }
  return raw ? JSON.parse(raw) : {};
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "GET") {
    const state = await readState();
    return res.status(200).json({
      ok: true,
      route: "state",
      demo: true,
      backend: stateBackend(),
      state,
    });
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch {
    return res.status(400).json({ ok: false, error: "Invalid JSON body." });
  }

  const command = String(body.command || "").trim().toUpperCase();
  const source = String(body.source || "api").slice(0, 40);
  if (!COMMANDS.includes(command)) {
    return res.status(400).json({
      ok: false,
      error: "Unknown command. Use STATUS, RESTART, STOP or HELP.",
      state: await readState(),
    });
  }

  const state = await applyCommand(command, source);
  return res.status(200).json({
    ok: true,
    route: "state",
    demo: true,
    backend: stateBackend(),
    command,
    source,
    state,
    reply: replyForState(command, state),
  });
}
