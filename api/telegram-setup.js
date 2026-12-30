// TaoPocket Telegram webhook setup (Vercel serverless).
//
// Why this exists: registering a Telegram webhook normally means opening
// https://api.telegram.org/bot<TOKEN>/setWebhook?... in a browser, which
// forces the bot token into a URL a phone user has to assemble by hand.
// This route does it server-side instead, using the token/secret already
// stored in Vercel environment variables. The token and secret are never
// returned, logged, or accepted from the caller.
//
// Safety: the webhook URL and allowed updates are hard-coded below, so
// calling this endpoint can only (re)point the bot at TaoPocket's own
// /api/telegram route — it cannot redirect the webhook anywhere else,
// change the secret to a caller-chosen value, or read any secret back.
// It is therefore idempotent: repeated calls set exactly the same
// webhook. A short warm-instance cooldown limits accidental hammering.
//
//   POST /api/telegram-setup   -> setWebhook + getWebhookInfo (sanitized)
//   GET  /api/telegram-setup   -> getWebhookInfo only (sanitized, read-only)
//
// Secrets live ONLY in Vercel environment variables, never in code/chat:
//   TELEGRAM_BOT_TOKEN
//   TELEGRAM_WEBHOOK_SECRET (optional; passed as secret_token when set)

const WEBHOOK_URL =
  "https://taopocket-be-nice-hackathon-and-project.vercel.app/api/telegram";
const ALLOWED_UPDATES = ["message", "callback_query"];
const COOLDOWN_MS = 10 * 1000;

let lastSetupAt = 0;

function env(name) {
  return String(process.env[name] || "").trim();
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
    body: JSON.stringify(payload || {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    // Deliberately do not include Telegram's description verbatim in a way
    // that could echo request data; status + error_code are enough.
    const err = new Error(`Telegram Bot API ${res.status}`);
    err.status = res.status;
    err.code = data.error_code || null;
    throw err;
  }
  return data;
}

function sanitizeWebhookInfo(info) {
  const result = info?.result || {};
  return {
    url: result.url || "",
    urlMatchesExpected: result.url === WEBHOOK_URL,
    pendingUpdateCount:
      typeof result.pending_update_count === "number"
        ? result.pending_update_count
        : null,
    allowedUpdates: Array.isArray(result.allowed_updates)
      ? result.allowed_updates
      : null,
    hasCustomCertificate: Boolean(result.has_custom_certificate),
    lastErrorDate: result.last_error_date || null,
    // Telegram's last_error_message describes delivery failures (e.g.
    // "Wrong response from the webhook"); it does not contain secrets.
    lastErrorMessage: result.last_error_message
      ? String(result.last_error_message).slice(0, 200)
      : null,
  };
}

export default async function handler(req, res) {
  const configured = {
    botToken: Boolean(env("TELEGRAM_BOT_TOKEN")),
    webhookSecret: Boolean(env("TELEGRAM_WEBHOOK_SECRET")),
  };

  if (!configured.botToken) {
    return res.status(200).json({
      ok: false,
      route: "telegram-setup",
      error: "telegram_not_configured",
      configured,
      webhookUrl: WEBHOOK_URL,
    });
  }

  try {
    if (req.method === "GET") {
      const info = await telegramApi("getWebhookInfo", {});
      return res.status(200).json({
        ok: true,
        route: "telegram-setup",
        action: "getWebhookInfo",
        configured,
        webhookUrl: WEBHOOK_URL,
        webhook: sanitizeWebhookInfo(info),
      });
    }

    if (req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      return res.status(405).json({ ok: false, error: "Method not allowed." });
    }

    const now = Date.now();
    if (now - lastSetupAt < COOLDOWN_MS) {
      const info = await telegramApi("getWebhookInfo", {});
      return res.status(200).json({
        ok: true,
        route: "telegram-setup",
        action: "setWebhook",
        cooledDown: true,
        configured,
        webhookUrl: WEBHOOK_URL,
        webhook: sanitizeWebhookInfo(info),
      });
    }
    lastSetupAt = now;

    const payload = {
      url: WEBHOOK_URL,
      allowed_updates: ALLOWED_UPDATES,
      drop_pending_updates: false,
    };
    const secret = env("TELEGRAM_WEBHOOK_SECRET");
    if (secret) payload.secret_token = secret;

    await telegramApi("setWebhook", payload);
    const info = await telegramApi("getWebhookInfo", {});
    const webhook = sanitizeWebhookInfo(info);

    return res.status(200).json({
      ok: webhook.urlMatchesExpected,
      route: "telegram-setup",
      action: "setWebhook",
      configured,
      webhookUrl: WEBHOOK_URL,
      allowedUpdates: ALLOWED_UPDATES,
      webhook,
    });
  } catch (e) {
    return res.status(200).json({
      ok: false,
      route: "telegram-setup",
      error: e.code || "telegram_setup_failed",
      status: e.status || null,
      configured,
      webhookUrl: WEBHOOK_URL,
    });
  }
}
