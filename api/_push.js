// TaoPocket Web Push pop-up notifications (Core 1).
//
// Real phone pop-ups (like Telegram's) for miner STOP/RESTART, sent
// in addition to the Telegram alert and the persisted site
// notification. Uses the maintained `web-push` package for VAPID
// signing + payload encryption rather than hand-rolling RFC 8291/8292
// crypto. VAPID_PRIVATE_KEY lives only in Vercel env; the public key
// is served to the browser so it can subscribe. Subscription
// endpoints/keys are stored in the authoritative core document and
// must never be returned by any public route.
import { readCore, mutateCore, StoreError } from "./_store.js";

export const PUSH_CAP = 100;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_ACTOR_MAX = 10;
const RATE_GLOBAL_MAX = 60;

export function vapidConfig() {
  const publicKey = String(process.env.VAPID_PUBLIC_KEY || "").trim();
  const privateKey = String(process.env.VAPID_PRIVATE_KEY || "").trim();
  const subject = String(process.env.VAPID_SUBJECT || "https://taopocket.vercel.app").trim();
  return publicKey && privateKey ? { publicKey, privateKey, subject } : null;
}
export const pushConfigured = () => Boolean(vapidConfig());

const b64uBytes = (s) => {
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(s)) return -1;
  try { return Buffer.from(s, "base64url").length; } catch { return -1; }
};

/** Validate a browser PushSubscription JSON. Returns {ok, subscription|error}. */
export function validateSubscription(input) {
  const sub = input && typeof input === "object" ? input : null;
  const endpoint = String(sub?.endpoint || "").trim();
  const p256dh = String(sub?.keys?.p256dh || "").trim();
  const auth = String(sub?.keys?.auth || "").trim();
  let url;
  try { url = new URL(endpoint); } catch { return { ok: false, error: "Invalid push endpoint." }; }
  if (url.protocol !== "https:" || endpoint.length > 2048) {
    return { ok: false, error: "Push endpoint must be an https URL." };
  }
  // p256dh is an uncompressed P-256 point (65 bytes); auth is >=16 bytes.
  if (b64uBytes(p256dh) !== 65 || b64uBytes(auth) < 16 || b64uBytes(auth) > 64) {
    return { ok: false, error: "Invalid push subscription keys." };
  }
  return { ok: true, subscription: { endpoint, keys: { p256dh, auth } } };
}

export function upsertSubscription(list, sub, cap = PUSH_CAP) {
  const rest = (Array.isArray(list) ? list : []).filter((s) => s.endpoint !== sub.endpoint);
  return [...rest, { ...sub, createdAt: new Date().toISOString() }].slice(-cap);
}
export function removeSubscription(list, endpoint) {
  return (Array.isArray(list) ? list : []).filter((s) => s.endpoint !== endpoint);
}

/** Payload the service worker renders as a pop-up. */
export function pushPayloadFor(notification) {
  return JSON.stringify({
    title: `TaoPocket — ${notification.title}`,
    body: notification.detail,
    icon: "/assets/taopocket-logo.jpg",
    badge: "/assets/taopocket-logo.jpg",
    tag: notification.id,
    url: "/",
    command: notification.command,
    at: notification.at,
  });
}

/**
 * Send to every subscription via `sender(sub, payloadString)`.
 * 404/410 from the push service means the subscription is dead and
 * must be pruned. Returns counts + dead endpoints (server-side only).
 */
export async function sendPushNotifications(subscriptions, payload, sender) {
  const result = { attempted: 0, sent: 0, failed: 0, prunedEndpoints: [] };
  for (const sub of subscriptions || []) {
    result.attempted += 1;
    try {
      await sender(sub, payload);
      result.sent += 1;
    } catch (e) {
      result.failed += 1;
      const status = Number(e?.statusCode || e?.status || 0);
      if (status === 404 || status === 410) result.prunedEndpoints.push(sub.endpoint);
    }
  }
  return result;
}

async function defaultSender(sub, payload) {
  const cfg = vapidConfig();
  const webpush = (await import("web-push")).default;
  webpush.setVapidDetails(cfg.subject, cfg.publicKey, cfg.privateKey);
  await webpush.sendNotification(
    { endpoint: sub.endpoint, keys: sub.keys },
    payload,
    { TTL: 3600, urgency: "high" }
  );
}

function checkPushRate(doc, actorKey, nowMs) {
  const rate = doc.pushRate;
  rate.global = rate.global.filter((t) => nowMs - t < RATE_WINDOW_MS);
  for (const key of Object.keys(rate.actors)) {
    rate.actors[key] = (rate.actors[key] || []).filter((t) => nowMs - t < RATE_WINDOW_MS);
    if (!rate.actors[key].length) delete rate.actors[key];
  }
  const actor = actorKey ? rate.actors[actorKey] || [] : [];
  if ((actorKey && actor.length >= RATE_ACTOR_MAX) || rate.global.length >= RATE_GLOBAL_MAX) {
    throw new StoreError("push_rate_limited", "Too many notification changes. Wait a few minutes and try again.", 429);
  }
  rate.global.push(nowMs);
  if (actorKey) rate.actors[actorKey] = [...actor, nowMs];
}

/** Record a counts-only subscribe/test attempt for diagnosis. */
async function recordSubscribeResult(action, ok, errorCode, subscribers) {
  try {
    await mutateCore((draft) => {
      draft.pushLastSubscribeResult = {
        action: String(action || "").slice(0, 20), ok: Boolean(ok),
        at: new Date().toISOString(),
        subscribers: Number.isFinite(subscribers) ? subscribers : draft.pushSubscriptions.length,
        error: errorCode ? String(errorCode).slice(0, 60) : null,
      };
    });
  } catch { /* diagnosis must never break the subscribe path */ }
}

/** Subscribe/unsubscribe with rate limiting. Never returns endpoints. */
export async function setPushSubscription(action, input, actorKey) {
  let endpoint = null;
  let subscription = null;
  try {
    if (action === "subscribe") {
      const v = validateSubscription(input);
      if (!v.ok) throw new StoreError("invalid_subscription", v.error, 400);
      subscription = v.subscription;
      endpoint = subscription.endpoint;
    } else if (action === "unsubscribe") {
      endpoint = String(input?.endpoint || "").trim();
      if (!endpoint || endpoint.length > 2048) {
        throw new StoreError("invalid_subscription", "Invalid push endpoint.", 400);
      }
    } else {
      throw new StoreError("invalid_action", "Use subscribe, unsubscribe or test.", 400);
    }
    const { doc } = await mutateCore((draft) => {
      checkPushRate(draft, actorKey || null, Date.now());
      draft.pushSubscriptions = action === "subscribe"
        ? upsertSubscription(draft.pushSubscriptions, subscription)
        : removeSubscription(draft.pushSubscriptions, endpoint);
      draft.pushLastSubscribeResult = {
        action, ok: true, at: new Date().toISOString(),
        subscribers: draft.pushSubscriptions.length, error: null,
      };
    }, { verify: true });
    return { ok: true, subscribed: action === "subscribe", subscribers: doc.pushSubscriptions.length };
  } catch (e) {
    await recordSubscribeResult(action, false, e?.code || "subscribe_failed");
    throw e;
  }
}

/**
 * One-tap proof: send a test pop-up to the requesting phone's own
 * subscription only (matched by endpoint, never broadcast, no miner
 * state change). Rate-limited like subscribe. opts.sender for tests.
 */
export async function sendTestPush(input, actorKey, opts = {}) {
  const endpoint = String(input?.endpoint || "").trim();
  try {
    if (!endpoint || endpoint.length > 2048) {
      throw new StoreError("invalid_subscription", "Turn on pop-up alerts on this phone first.", 400);
    }
    if (!opts.sender && !vapidConfig()) {
      throw new StoreError("push_not_configured", "Pop-up alerts are not configured on the server yet.", 503);
    }
    let target = null;
    const { doc } = await mutateCore((draft) => {
      checkPushRate(draft, actorKey || null, Date.now());
      target = draft.pushSubscriptions.find((s) => s.endpoint === endpoint) || null;
    }, { verify: true });
    if (!target) {
      throw new StoreError("not_subscribed", "This phone is not subscribed yet. Tap Turn on pop-up alerts first.", 404);
    }
    const payload = JSON.stringify({
      title: "TaoPocket alerts are on ✓",
      body: "Test pop-up — miner STOP/RESTART will buzz this phone like Telegram.",
      icon: "/assets/taopocket-logo.jpg",
      badge: "/assets/taopocket-logo.jpg",
      tag: "taopocket-test",
      url: "/",
      command: "TEST",
      at: new Date().toISOString(),
    });
    const sent = await sendPushNotifications([target], payload, opts.sender || defaultSender);
    if (sent.prunedEndpoints.length) {
      await mutateCore((draft) => {
        for (const ep of sent.prunedEndpoints) {
          draft.pushSubscriptions = removeSubscription(draft.pushSubscriptions, ep);
        }
      }).catch(() => {});
    }
    await recordSubscribeResult("test", sent.sent > 0,
      sent.sent > 0 ? null : "test_send_failed", doc.pushSubscriptions.length);
    if (!sent.sent) {
      throw new StoreError("test_send_failed", "Test pop-up could not be delivered to this phone. Tap Turn on pop-up alerts again.", 502);
    }
    return { ok: true, test: true, sent: sent.sent, subscribers: doc.pushSubscriptions.length };
  } catch (e) {
    if (e?.code !== "test_send_failed") {
      await recordSubscribeResult("test", false, e?.code || "test_failed");
    }
    throw e;
  }
}

/**
 * Send one pop-up per real control change, deduped by commandSeq:
 * the seq is claimed in the authoritative doc before sending, so a
 * retry/duplicate command can never double-pop. opts.sender is for
 * tests. Never throws into the command path.
 */
export async function notifyPushSubscribers(notification, opts = {}) {
  const result = { attempted: 0, sent: 0, failed: 0, pruned: 0, skipped: null, subscribers: 0 };
  const seq = Number(String(notification?.id || "").replace("cmd-", "")) || 0;
  try {
    if (!opts.sender && !vapidConfig()) result.skipped = "vapid_not_configured";
    else if (!Number.isInteger(seq) || seq < 1) result.skipped = "invalid_notification";
    else {
      const { doc: before } = await readCore();
      result.subscribers = before.pushSubscriptions.length;
      if (!result.subscribers) {
        result.skipped = "no_subscribers";
      } else {
        let claimed = false;
        const { doc } = await mutateCore((draft) => {
          if ((draft.pushLastSentSeq || 0) >= seq) return false;
          draft.pushLastSentSeq = seq;
          claimed = true;
        });
        if (!claimed) {
          result.skipped = "duplicate_command_seq";
        } else {
          const sent = await sendPushNotifications(
            doc.pushSubscriptions, pushPayloadFor(notification), opts.sender || defaultSender);
          Object.assign(result, { attempted: sent.attempted, sent: sent.sent, failed: sent.failed, pruned: sent.prunedEndpoints.length });
          if (sent.prunedEndpoints.length) {
            await mutateCore((draft) => {
              for (const ep of sent.prunedEndpoints) {
                draft.pushSubscriptions = removeSubscription(draft.pushSubscriptions, ep);
              }
            }).catch(() => {});
          }
        }
      }
    }
  } catch (e) {
    result.skipped = `push_error:${e?.code || "unknown"}`;
    console.error("web push notify failed:", e?.code || "", e?.message || e);
  }
  // Persist a counts-only summary for EVERY outcome, including
  // skipped ones — an early return here is why pushLastResult
  // stayed null through real commands with zero subscribers.
  try {
    await mutateCore((draft) => {
      draft.pushLastResult = { seq, at: new Date().toISOString(),
        attempted: result.attempted, sent: result.sent, failed: result.failed,
        subscribers: result.subscribers, skipped: result.skipped };
    });
  } catch {}
  console.log("web push notify", notification?.id, JSON.stringify(result));
  return result;
}

/**
 * HTTP handler for /api/push, served via a vercel.json rewrite to
 * /api/state?route=push — the Hobby plan caps deployments at 12
 * serverless functions and TaoPocket is already at the cap, so the
 * push endpoint shares the state function instead of adding one.
 * GET returns {configured, publicKey} (public key only, issues the
 * demo-session cookie); POST subscribe/unsubscribe requires
 * same-origin + custom header + signed demo session + rate limit.
 * Responses carry counts only, never endpoints/keys.
 */
export async function handlePushRequest(req, res) {
  const { authorizeDashboardControl, issueControlSession } = await import("./_auth.js");
  if (req.method === "GET") {
    issueControlSession(req, res);
    const cfg = vapidConfig();
    let diag = { subscribers: null, pushLastSentSeq: null, pushLastResult: null,
      pushLastSubscribeResult: null, telegramLastAlertResult: null };
    try {
      const { doc } = await readCore();
      diag = { subscribers: doc.pushSubscriptions.length,
        pushLastSentSeq: doc.pushLastSentSeq, pushLastResult: doc.pushLastResult,
        pushLastSubscribeResult: doc.pushLastSubscribeResult,
        telegramLastAlertResult: doc.telegramLastAlertResult };
    } catch {}
    return res.status(200).json({
      ok: true, route: "push", configured: pushConfigured(),
      publicKey: cfg ? cfg.publicKey : null, ...diag,
    });
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }
  const auth = authorizeDashboardControl(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, code: auth.code, error: auth.error });
  let body = req.body;
  if (!body || typeof body !== "object" || Buffer.isBuffer(body)) {
    try {
      let raw = "";
      if (Buffer.isBuffer(body)) raw = body.toString("utf8");
      else if (typeof body === "string") raw = body;
      else {
        const chunks = [];
        for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        raw = Buffer.concat(chunks).toString("utf8");
      }
      body = raw ? JSON.parse(raw) : {};
    } catch {
      return res.status(400).json({ ok: false, error: "Invalid JSON body." });
    }
  }
  const action = String(body.action || "").trim().toLowerCase();
  if (action === "test") {
    const out = await sendTestPush({ endpoint: body.endpoint }, auth.actorKey);
    return res.status(200).json({ ok: true, route: "push", ...out });
  }
  const input = action === "subscribe" ? body.subscription : { endpoint: body.endpoint };
  const out = await setPushSubscription(action, input, auth.actorKey);
  return res.status(200).json({ ok: true, route: "push", ...out });
}
