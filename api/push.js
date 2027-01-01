// TaoPocket Web Push subscription endpoint.
//
//   GET  /api/push -> {configured, publicKey} (public key only; also
//                     issues the dashboard demo-session cookie)
//   POST {action:"subscribe", subscription:{endpoint,keys}}
//   POST {action:"unsubscribe", endpoint}
//        -> same-origin + custom header + signed demo session +
//           rate limit (same pattern as dashboard miner control).
// Subscription endpoints/keys are never returned by this or any
// other public route; responses carry counts only.
import { authorizeDashboardControl, issueControlSession } from "./_auth.js";
import { pushConfigured, setPushSubscription, vapidConfig } from "./_push.js";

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
  try {
    if (req.method === "GET") {
      issueControlSession(req, res);
      const cfg = vapidConfig();
      return res.status(200).json({
        ok: true,
        route: "push",
        configured: pushConfigured(),
        publicKey: cfg ? cfg.publicKey : null,
      });
    }
    if (req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      return res.status(405).json({ ok: false, error: "Method not allowed." });
    }
    const auth = authorizeDashboardControl(req);
    if (!auth.ok) return res.status(auth.status).json({ ok: false, code: auth.code, error: auth.error });
    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      return res.status(400).json({ ok: false, error: "Invalid JSON body." });
    }
    const action = String(body.action || "").trim().toLowerCase();
    const input = action === "subscribe" ? body.subscription : { endpoint: body.endpoint };
    const out = await setPushSubscription(action, input, auth.actorKey);
    return res.status(200).json({ ok: true, route: "push", ...out });
  } catch (e) {
    const status = Number(e?.status) || 503;
    console.error("push endpoint failed:", e?.code || "", e?.message || e);
    return res.status(status).json({
      ok: false,
      code: e?.code || "push_unavailable",
      error: e?.message || "Pop-up notifications are unavailable right now.",
    });
  }
}
