// TaoPocket Telegram — public judge fallback webhook (Vercel serverless).
//
// WhatsApp remains TaoPocket's main control surface. This Telegram bot is
// a public fallback so hackathon judges can test the same allowlisted
// commands without registering a phone number while Meta reviews the
// public WhatsApp number. Commands control the live testnet miner agent.
//
// Secrets live ONLY in Vercel environment variables, never in code/chat:
//   TELEGRAM_BOT_TOKEN       (from BotFather)
//   TELEGRAM_WEBHOOK_SECRET  (optional but recommended; the same value is
//                             passed as secret_token to Telegram setWebhook
//                             and checked in X-Telegram-Bot-Api-Secret-Token)

import crypto from "node:crypto";
import { commandOf, replyForState, sharedAlertSubscription, sharedCommand } from "./_miner.js";
import { linkTelegramChat, minersForChat } from "./_miners.js";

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

export function telegramAlertActionOf(text) {
  const raw = String(text || "").trim();
  if (/^\/?alertsoff(@[A-Za-z0-9_]+)?\b/i.test(raw)) return "unsubscribe";
  if (/^\/?alerts(@[A-Za-z0-9_]+)?\b/i.test(raw)) return "subscribe";
  // /start (incl. deep link t.me/Taopocketbot?start=alerts) turns
  // alerts ON automatically: opening the bot is the opt-in, and the
  // welcome reply says so with /alertsoff to stop. This fixes the
  // "stopped/restarted but no Telegram ping" gap where subscribers=0
  // because nobody sent a separate /alerts command.
  if (/^\/start(@[A-Za-z0-9_]+)?(\s+\S+)?\s*$/i.test(raw)) return "subscribe";
  return null;
}

export function isTelegramStart(text) {
  return /^\/start(@[A-Za-z0-9_]+)?(\s+\S+)?\s*$/i.test(String(text || "").trim());
}

export function telegramCommandOf(text) {
  const raw = String(text || "").trim();
  if (/^\/(start|help)(@[A-Za-z0-9_]+)?\b/i.test(raw)) return "HELP";
  // Strip Telegram command syntax such as /status@TaoPocketBot.
  const cleaned = raw.replace(/^\/([A-Za-z]+)(@[A-Za-z0-9_]+)?\b/, "$1");
  return commandOf(cleaned);
}

export function telegramReplyFor(text, state) {
  const command = telegramCommandOf(text);
  if (!command) return null;
  if (command === "HELP") {
    return [
      "👋 Welcome to TaoPocket. WhatsApp is the main product; this Telegram bot is live now.",
      "🔔 Alerts are ON for this chat: I will ping you here when the miner is stopped or restarted from the dashboard. Send /alertsoff to stop pings.",
      "Control from here, no website needed: STATUS · RESTART · STOP · HELP",
      "Live testnet miner UID 1 on NetUID 824 — no keys, real TAO, or mainnet.",
    ].join(String.fromCharCode(10));
  }
  return replyForState(command, state);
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
    [
      { text: "🔔 ALERTS ON", callback_data: "/alerts" },
      { text: "🔕 ALERTS OFF", callback_data: "/alertsoff" },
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
      commands: ["/start", "STATUS", "RESTART", "STOP", "HELP", "/alerts", "/alertsoff", "/link CODE", "/myminer"],
    });
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }

  const secret = env("TELEGRAM_WEBHOOK_SECRET");
  // Fail closed: without the webhook secret anyone could forge a
  // Telegram update and STOP/RESTART the miner or make the bot spam
  // arbitrary chats. Production has the secret configured.
  if (!secret) {
    return res.status(503).json({ ok: false, code: "telegram_webhook_secret_unconfigured", error: "Telegram webhook secret is not configured; commands are disabled." });
  }
  if (!timingSafeEqual(req.headers?.["x-telegram-bot-api-secret-token"], secret)) {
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
  const linkMatch = String(text || "").trim().match(/^\/link(?:@[A-Za-z0-9_]+)?\s+(\d{6})\s*$/i);
  const myMiner = /^\/myminer(?:@[A-Za-z0-9_]+)?\s*$/i.test(String(text || "").trim());
  if ((linkMatch || myMiner) && chatId) {
    let reply;
    if (linkMatch) {
      const out = await linkTelegramChat(linkMatch[1], chatId).catch(() => ({ ok: false, error: "Linking failed just now — try again." }));
      reply = out.ok
        ? `🔔 Linked! Telegram alerts ON for your miner UID ${out.uid} on NetUID 824. I will ping you here if it stops sending heartbeats, and when it recovers. Send /myminer anytime for its status.`
        : `TaoPocket: ${out.error}`;
    } else {
      const mine = await minersForChat(chatId).catch(() => []);
      reply = mine.length
        ? mine.map((m) => `⛏️ Your miner UID ${m.uid}: ${m.status}${m.score != null ? ` · score ${m.score}/100` : ""}${m.heartbeatAgeS != null ? ` · heartbeat ${m.heartbeatAgeS}s ago` : " · no heartbeat yet"}. (NetUID 824 testnet)`).join("\n")
        : "No miner linked to this chat yet. Pair in the Mine tab at taopocket.vercel.app, then send /link CODE here.";
    }
    try {
      if (callback?.id) await telegramApi("answerCallbackQuery", { callback_query_id: callback.id });
      await telegramApi("sendMessage", { chat_id: chatId, text: reply, reply_markup: COMMAND_KEYBOARD, disable_web_page_preview: true });
    } catch {}
    return res.status(200).json({ ok: true, route: "telegram", answered: [{ command: linkMatch ? "/link" : "/myminer" }] });
  }
  const alertAction = telegramAlertActionOf(text);
  const command = alertAction ? null : telegramCommandOf(text);
  let reply = null;
  let sharedState = null;
  if (alertAction && chatId) {
    const sub = await sharedAlertSubscription(chatId, alertAction === "subscribe").catch(() => ({ ok: false }));
    if (isTelegramStart(text)) {
      reply = sub.ok ? telegramReplyFor(text, null)
        : "👋 Welcome to TaoPocket. Alerts could not be saved just now — send /alerts to turn them on. Commands: STATUS · RESTART · STOP · HELP";
    } else {
      reply = alertAction === "subscribe"
        ? "🔔 TaoPocket alerts ON. I will ping you here when the testnet miner is stopped or restarted from the dashboard. Send /alertsoff to stop."
        : "🔕 TaoPocket alerts OFF. You will not get dashboard stop/restart pings. Send /alerts to turn them back on.";
      if (!sub.ok) reply = "TaoPocket: could not save your alert setting. Please try /alerts again.";
    }
    if (sub.ok) console.log("telegram alert subscription", alertAction, "subscribers", sub.subscribers);
  } else if (command) {
    try {
      const shared = await sharedCommand(command, "telegram");
      sharedState = shared.state;
      reply = command === "HELP" ? telegramReplyFor(text, sharedState) : shared.reply;
    } catch (e) {
      console.error("telegram command failed:", e?.code || "", e?.message || e);
      reply = "TaoPocket: miner state is unavailable right now, so that command was NOT applied. Please try STATUS again shortly.";
    }
  }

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
      answered: [{ command: command || alertAction }],
      state: sharedState,
      configured: cfg,
    });
  } catch (e) {
    // Release duplicate claim so Telegram can retry after configuration is fixed.
    if (updateId !== undefined) seenUpdateIds.delete(updateId);
    return res.status(200).json({
      ok: false,
      route: "telegram",
      answered: [],
      sendErrors: [{ command: command || alertAction, status: e.status || null, code: e.code || null }],
      configured: cfg,
    });
  }
}
