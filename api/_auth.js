// Dashboard demo-session auth for miner STOP/RESTART (Phase 1).
//
// Judges must be able to test control without an account, so this is
// deliberately a short-lived signed demo session, not identity auth:
// GET /api/state issues an HttpOnly, SameSite=Strict cookie; control
// POSTs additionally require a custom header and a same-origin
// Origin/Referer. That blocks cross-site form/fetch abuse and direct
// unauthenticated API calls, and per-actor + global rate limits in the
// authoritative store bound flipping. It does not prove who a judge
// is — a determined visitor can still obtain a session from the site,
// which is the accepted hackathon-demo trade-off, stated honestly.
//
// Signing key: TAOPOCKET_CONTROL_SECRET if set, otherwise derived
// from AGENT_SECRET (or the Blob token in preview, where the agent
// secret is production-scoped) with HKDF domain separation. The
// underlying secret itself is never used directly or exposed.
import crypto from "node:crypto";

const COOKIE = "taopocket_control";
const TTL_S = 2 * 60 * 60;

function signingKey() {
  const raw = String(
    process.env.TAOPOCKET_CONTROL_SECRET ||
    process.env.AGENT_SECRET ||
    process.env.BLOB_READ_WRITE_TOKEN || ""
  ).trim();
  if (!raw) return null;
  return Buffer.from(
    crypto.hkdfSync("sha256", raw, "taopocket-control-v1", "demo-session-signing", 32)
  );
}
export const controlAuthConfigured = () => Boolean(signingKey());

const b64u = (buf) => Buffer.from(buf).toString("base64url");
function sign(payload) {
  const key = signingKey();
  if (!key) return null;
  return b64u(crypto.createHmac("sha256", key).update(payload).digest());
}
function safeEqual(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function issueControlSession(req, res) {
  if (!signingKey()) return false;
  if (verifyControlSession(req).ok) return false; // keep existing session/rate bucket
  const exp = Math.floor(Date.now() / 1000) + TTL_S;
  const nonce = crypto.randomBytes(12).toString("base64url");
  const payload = `v1.${exp}.${nonce}`;
  const token = `${payload}.${sign(payload)}`;
  const secure = String(req.headers?.["x-forwarded-proto"] || "").includes("https") ||
    String(req.headers?.host || "").includes("vercel.app");
  res.setHeader(
    "Set-Cookie",
    `${COOKIE}=${token}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${TTL_S}${secure ? "; Secure" : ""}`
  );
  return true;
}

export function verifyControlSession(req) {
  if (!signingKey()) return { ok: false, code: "control_auth_unconfigured" };
  const cookie = String(req.headers?.cookie || "");
  const match = cookie.split(";").map((s) => s.trim()).find((s) => s.startsWith(`${COOKIE}=`));
  if (!match) return { ok: false, code: "control_session_required" };
  const token = match.slice(COOKIE.length + 1);
  const parts = token.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") return { ok: false, code: "control_session_invalid" };
  const payload = parts.slice(0, 3).join(".");
  if (!safeEqual(parts[3], sign(payload))) return { ok: false, code: "control_session_invalid" };
  const exp = Number(parts[1]);
  if (!Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) {
    return { ok: false, code: "control_session_expired" };
  }
  return { ok: true, nonce: parts[2], expiresAt: exp };
}

function sameOrigin(req) {
  const host = String(req.headers?.host || "").toLowerCase();
  if (!host) return false;
  const candidate = req.headers?.origin || req.headers?.referer;
  if (!candidate) return false;
  try {
    return new URL(String(candidate)).host.toLowerCase() === host;
  } catch {
    return false;
  }
}

export function clientIp(req) {
  const fwd = String(req.headers?.["x-forwarded-for"] || "").split(",")[0].trim();
  return fwd || String(req.headers?.["x-real-ip"] || "unknown").trim() || "unknown";
}

/** Returns {ok, actorKey} or {ok:false, status, code, error}. */
export function authorizeDashboardControl(req) {
  if (!controlAuthConfigured()) {
    return {
      ok: false, status: 503, code: "control_auth_unconfigured",
      error: "Miner control is disabled: no control/agent secret is configured on the server.",
    };
  }
  if (String(req.headers?.["x-taopocket-control"] || "") !== "1") {
    return {
      ok: false, status: 403, code: "control_header_required",
      error: "Miner control requires the dashboard session. Open the dashboard and try again.",
    };
  }
  if (!sameOrigin(req)) {
    return {
      ok: false, status: 403, code: "control_origin_rejected",
      error: "Miner control is only accepted from the TaoPocket dashboard origin.",
    };
  }
  const session = verifyControlSession(req);
  if (!session.ok) {
    return {
      ok: false, status: 401, code: session.code,
      error: "Dashboard control session missing or expired. Refresh the page and try again.",
    };
  }
  const actorKey = crypto
    .createHash("sha256")
    .update(`${clientIp(req)}|${session.nonce}`)
    .digest("hex")
    .slice(0, 24);
  return { ok: true, actorKey };
}
