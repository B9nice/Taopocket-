// TaoPocket WhatsApp — Meta WhatsApp Cloud API webhook route.
//
// Alternative to the Twilio trial template route in api/poll.js.
// Meta sends:
//   GET  ?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...
//   POST entry[].changes[].value.messages[] with X-Hub-Signature-256.
//
// Secrets live ONLY in Vercel environment variables, never in code/chat:
//   META_WHATSAPP_VERIFY_TOKEN  (value chosen by owner; same value in Meta)
//   META_WHATSAPP_TOKEN         (Meta access token)
//   META_WHATSAPP_PHONE_NUMBER_ID
//   META_APP_SECRET             (optional but recommended; enables
//                                X-Hub-Signature-256 verification)
// Optional:
//   META_GRAPH_API_VERSION      (defaults to v23.0)
//
// Free-form text replies are sent inside Meta's 24-hour customer-service
// window opened by the inbound command. Commands control live testnet Miner UID 1.

import crypto from "node:crypto";
import { commandOf, sharedCommand } from "./_miner.js";

// Ask Vercel/Node not to parse the body so signature verification can use
// the exact raw bytes Meta signed. The handler also tolerates a parsed body.
export const config = { api: { bodyParser: false } };

const seenMessageIds = new Map(); // id -> timestamp; best-effort warm guard
const SEEN_TTL_MS = 24 * 60 * 60 * 1000;

function env(name) {
  return String(process.env[name] || "").trim();
}

function configured() {
  return {
    verifyToken: Boolean(env("META_WHATSAPP_VERIFY_TOKEN")),
    accessToken: Boolean(env("META_WHATSAPP_TOKEN")),
    phoneNumberId: Boolean(env("META_WHATSAPP_PHONE_NUMBER_ID")),
    appSecret: Boolean(env("META_APP_SECRET")),
  };
}

function timingSafeEqual(a, b) {
  const left = Buffer.from(String(a || ""));
  const right = Buffer.from(String(b || ""));
  if (!left.length || left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

async function readRawBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === "string") return Buffer.from(req.body);
  if (req.body && typeof req.body === "object") {
    return Buffer.from(JSON.stringify(req.body));
  }
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function verifySignature(rawBody, header, appSecret) {
  // Fail closed: without META_APP_SECRET a forged webhook could
  // STOP/RESTART the miner. Set META_APP_SECRET to enable commands.
  if (!appSecret) return { checked: false, ok: false, unconfigured: true };
  const supplied = String(header || "").trim().toLowerCase();
  if (!supplied.startsWith("sha256=")) return { checked: true, ok: false };
  const expected =
    "sha256=" +
    crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");
  return { checked: true, ok: timingSafeEqual(supplied, expected) };
}

export function extractMessages(payload) {
  const messages = [];
  for (const entry of payload?.entry || []) {
    for (const change of entry?.changes || []) {
      const value = change?.value || {};
      for (const message of value.messages || []) messages.push(message);
    }
  }
  return messages;
}

export function messageText(message) {
  return (
    message?.text?.body ||
    message?.button?.text ||
    message?.button?.payload ||
    message?.interactive?.button_reply?.title ||
    message?.interactive?.button_reply?.id ||
    message?.interactive?.list_reply?.title ||
    message?.interactive?.list_reply?.id ||
    ""
  );
}

function pruneSeen(now = Date.now()) {
  for (const [id, at] of seenMessageIds) {
    if (now - at > SEEN_TTL_MS) seenMessageIds.delete(id);
  }
}

async function sendText(to, body) {
  const token = env("META_WHATSAPP_TOKEN");
  const phoneNumberId = env("META_WHATSAPP_PHONE_NUMBER_ID");
  const version = env("META_GRAPH_API_VERSION") || "v23.0";
  if (!token || !phoneNumberId) {
    const err = new Error("Meta WhatsApp send variables are not configured.");
    err.code = "meta_not_configured";
    throw err;
  }
  const recipient = String(to || "").replace(/\D/g, "");
  if (!recipient) {
    const err = new Error("Inbound message has no sender number.");
    err.code = "missing_sender";
    throw err;
  }
  const res = await fetch(
    `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(phoneNumberId)}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: recipient,
        type: "text",
        text: { preview_url: false, body },
      }),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`Meta Graph API ${res.status}`);
    err.status = res.status;
    err.code = data?.error?.code || null;
    err.subcode = data?.error?.error_subcode || null;
    throw err;
  }
  return data;
}

export default async function handler(req, res) {
  const cfg = configured();

  if (req.method === "GET") {
    const mode = req.query?.["hub.mode"];
    const token = req.query?.["hub.verify_token"];
    const challenge = req.query?.["hub.challenge"];

    // Safe diagnostics when opened directly: booleans only, no values.
    if (!mode && !token && !challenge) {
      return res.status(200).json({
        ok: true,
        route: "meta-whatsapp",
        configured: cfg,
        readyForWebhookVerification: cfg.verifyToken,
        readyToSend: cfg.accessToken && cfg.phoneNumberId,
      });
    }

    if (
      mode === "subscribe" &&
      cfg.verifyToken &&
      timingSafeEqual(token, env("META_WHATSAPP_VERIFY_TOKEN")) &&
      challenge !== undefined
    ) {
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      return res.status(200).send(String(challenge));
    }
    return res.status(403).json({ ok: false, error: "Webhook verification failed." });
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }

  let rawBody;
  try {
    rawBody = await readRawBody(req);
  } catch {
    return res.status(400).json({ ok: false, error: "Could not read webhook body." });
  }

  const signature = verifySignature(
    rawBody,
    req.headers?.["x-hub-signature-256"],
    env("META_APP_SECRET")
  );
  if (!signature.ok) {
    return res.status(signature.unconfigured ? 503 : 401).json({
      ok: false,
      code: signature.unconfigured ? "meta_app_secret_unconfigured" : "invalid_signature",
      error: signature.unconfigured
        ? "META_APP_SECRET is not configured; WhatsApp commands are disabled until webhook signatures can be verified."
        : "Invalid webhook signature.",
    });
  }

  let payload;
  try {
    payload = rawBody.length ? JSON.parse(rawBody.toString("utf8")) : {};
  } catch {
    return res.status(400).json({ ok: false, error: "Invalid JSON webhook body." });
  }

  pruneSeen();
  const messages = extractMessages(payload);
  const answered = [];
  const ignored = [];
  const sendErrors = [];
  let duplicates = 0;

  for (const message of messages) {
    const id = String(message?.id || "");
    const text = messageText(message);
    const command = commandOf(text);

    if (!command) {
      ignored.push({ reason: "not_a_command" });
      continue;
    }
    if (id && seenMessageIds.has(id)) {
      duplicates += 1;
      continue;
    }
    // Claim before sending so a Meta retry in the same warm instance does
    // not produce a second reply. Release the claim if sending fails.
    if (id) seenMessageIds.set(id, Date.now());

    try {
      const shared = await sharedCommand(command, "meta-whatsapp");
      await sendText(message.from, shared.reply);
      answered.push({ command });
    } catch (e) {
      if (id) seenMessageIds.delete(id);
      sendErrors.push({
        command,
        status: e.status || null,
        code: e.code || null,
        subcode: e.subcode || null,
      });
    }
  }

  // Always acknowledge a valid webhook promptly; diagnostics contain only
  // counts/commands/error codes — no numbers, bodies, ids, or secrets.
  return res.status(200).json({
    ok: sendErrors.length === 0,
    route: "meta-whatsapp",
    signatureChecked: signature.checked,
    received: messages.length,
    answered,
    ignored: ignored.length,
    duplicates,
    sendErrors,
    configured: cfg,
  });
}
