// TaoPocket Telegram — public judge fallback webhook (Vercel serverless).
//
// WhatsApp remains TaoPocket's main control surface. This Telegram bot is
// a public fallback so hackathon judges can test the same allowlisted
// commands without registering a phone number while Meta reviews the
// public WhatsApp number. The miner is a demo simulation.
//
// Secrets live ONLY in Vercel environment variables, never in code/chat:
//   TELEGRAM_BOT_TOKEN       (from BotFather)
//   TELEGRAM_WEBHOOK_SECRET  (optional but recommended; the same value is
//                             passed as secret_token to Telegram setWebhook
//                             and checked in X-Telegram-Bot-Api-Secret-Token)

import crypto from "node:crypto";
import { commandOf } from "./poll.js";

const seenUpdateIds = new Map(); // update_id -> timestamp; warm-instance guard
const SEEN_TTL_MS = 24 * 60 * 60 * 1000;

function env(name) {
  return String(process.env[name] || "").trim();
}

function configured() {
  return {
    botToken: Boolean(env("TELEGRAM_BOT_TOKEN")),
    webhookSecret: Boolean(env("TELEGRAM_WEBHOOK_SECRET")),
  };
}

function timingSafeEqual(a, b) {
  const left = Buffer.from(String(a || ""));
  const right = Buffer.from(String(b || ""));
  if (!left.length || left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

export function telegramCommandOf(text) {
  const raw = String(text || "").trim();
  if (/^\/(start|help)(@[A-Za-z0-9_]+)?\b/i.test(raw)) return "HELP";
  // Strip Telegram command syntax such as /status@TaoPocketBot.
  const cleaned = raw.replace(/^\/([A-Za-z]+)(@[A-Za-z0-9_]+)?\b/, "$1");
  return commandOf(cleaned);
}

export function telegramReplyFor(text) {
  const command = telegramCommandOf(text);
  if (command === "RESTART") {
    return "✅ TaoPocket: Miner restarted. Status: RUNNING. Score 92. (Demo miner, testnet simulation)";
  }
  if (command === "STOP") {
    return "⚠️ TaoPocket: Miner stopped (simulated). Send RESTART to restart it.";
  }
  if (command === "HELP") {
    return [
      "👋 Welcome to TaoPocket — public Telegram fallback for judges.",
      "WhatsApp is the main product; this bot proves the same control flow while Meta reviews the public WhatsApp number.",
      "",
      "Commands:",
      "STATUS — check the demo miner",
      "RESTART — restart the demo miner",
      "STOP — simulate a miner stop",
      "HELP — show this message",
      "",
      "Demo miner only. No wallet keys, real TAO, or mainnet actions.",
    ].join("\n");
  }
  if (command === "STATUS") {
    return "⛏️ TaoPocket miner: RUNNING. Score 92. Uptime 99.1%. Send RESTART or HELP. (Demo miner)";
  }
  return null;
}

const COMMAND_KEYBOARD = {
  inline_keyboard: [
    [
      { text: "STATUS", callback_data: "STATUS" },
      { text: "RESTART", callback_data: "RESTART" },
    ],
    [
      { text: "STOP", callback_data: "STOP" },
      { text: "HELP", callback_data: "HELP" },
    ],
  ],
};

async function readJsonBody(req) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  let raw = "";
  if (Buffer.isBuffer(req.body)) raw = req.body.toString("utf8");
  else if (typeof req.body === "string") raw = req.body;
  else {
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    raw = Buffer.concat(chunks).toString("utf8");
  }
  return raw ? JSON.parse(raw) : {};
}

async function telegramApi(method, payload) {
  const token = env("TELEGRAM_BOT_TOKEN");
  if (!token) {
    const err = new Error("Telegram bot token is not configured.");
    err.code = "telegram_not_configured";
    throw err;
  }
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    const err = new Error(`Telegram Bot API ${res.status}`);
    err.status = res.status;
    err.code = data.error_code || null;
    throw err;
  }
  return data;
}

function pruneSeen(now = Date.now()) {
  for (const [id, at] of seenUpdateIds) {
    if (now - at > SEEN_TTL_MS) seenUpdateIds.delete(id);
  }
}

export default async function handler(req, res) {
  const cfg = configured();

  if (req.method === "GET") {
    return res.status(200).json({
      ok: true,
      route: "telegram",
      purpose: "public judge fallback; WhatsApp remains the main product",
      configured: cfg,
      readyToReceive: cfg.botToken,
      commands: ["/start", "STATUS", "RESTART", "STOP", "HELP"],
    });
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }

  const secret = env("TELEGRAM_WEBHOOK_SECRET");
  if (
    secret &&
    !timingSafeEqual(req.headers?.["x-telegram-bot-api-secret-token"], secret)
  ) {
    return res.status(401).json({ ok: false, error: "Invalid webhook secret." });
  }

  let update;
  try {
    update = await readJsonBody(req);
  } catch {
    return res.status(400).json({ ok: false, error: "Invalid JSON webhook body." });
  }

  pruneSeen();
  const updateId = update?.update_id;
  if (updateId !== undefined && seenUpdateIds.has(updateId)) {
    return res.status(200).json({ ok: true, route: "telegram", duplicate: true });
  }
  if (updateId !== undefined) seenUpdateIds.set(updateId, Date.now());

  const callback = update?.callback_query;
  const message = callback?.message || update?.message;
  const chatId = message?.chat?.id;
  const text = callback?.data || message?.text || "";
  const command = telegramCommandOf(text);
  const reply = telegramReplyFor(text);

  if (!chatId || !reply) {
    return res.status(200).json({
      ok: true,
      route: "telegram",
      ignored: true,
      reason: !chatId ? "no_chat" : "not_a_command",
      configured: cfg,
    });
  }

  try {
    if (callback?.id) {
      await telegramApi("answerCallbackQuery", { callback_query_id: callback.id });
    }
    await telegramApi("sendMessage", {
      chat_id: chatId,
      text: reply,
      reply_markup: COMMAND_KEYBOARD,
      disable_web_page_preview: true,
    });
    return res.status(200).json({
      ok: true,
      route: "telegram",
      answered: [{ command }],
      configured: cfg,
    });
  } catch (e) {
    // Release duplicate claim so Telegram can retry after configuration is fixed.
    if (updateId !== undefined) seenUpdateIds.delete(updateId);
    return res.status(200).json({
      ok: false,
      route: "telegram",
      answered: [],
      sendErrors: [{ command, status: e.status || null, code: e.code || null }],
      configured: cfg,
    });
  }
}
