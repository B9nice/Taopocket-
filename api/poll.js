// TaoPocket WhatsApp — no-webhook polling route (Vercel serverless).
// Keys live ONLY in Vercel environment variables:
//   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_WHATSAPP_FROM
// The page polls this route; it lists recent Twilio messages, answers
// fresh TaoPocket commands, and replies through Twilio. Miner is demo.

const COMMANDS = ["STATUS", "RESTART", "STOP", "HELP"];
const SANDBOX_NUMBER = "+17372508034";
const answeredSids = new Set();

export function normalizeNumber(value) {
  let v = String(value || "").trim().toLowerCase();
  if (v.startsWith("whatsapp:")) v = v.slice("whatsapp:".length).trim();
  const digits = v.replace(/\D/g, "");
  return digits ? `+${digits}` : "";
}

export function whatsappAddress(value) {
  const n = normalizeNumber(value);
  return n ? `whatsapp:${n}` : "";
}

export function commandOf(body) {
  const t = String(body || "").trim().toUpperCase();
  if (/^JOIN\b/.test(t)) return null; // sandbox join phrase
  const words = t.match(/[A-Z]+/g) || [];
  return words.find((w) => COMMANDS.includes(w)) || null;
}

export function replyFor(text) {
  const c = commandOf(text);
  if (c === "RESTART")
    return "✅ TaoPocket: Miner restarted. Status: RUNNING. Score 92. (Demo miner, testnet simulation)";
  if (c === "STOP")
    return "⚠️ TaoPocket: Miner stopped (simulated). Reply RESTART to restart it.";
  if (c === "HELP")
    return "TaoPocket commands: STATUS = check miner, RESTART = restart miner, STOP = simulate stop, HELP = this message.";
  return "⛏️ TaoPocket miner: RUNNING. Score 92. Uptime 99.1%. Reply RESTART or HELP.";
}

export function isTaoCommand(body) {
  return Boolean(commandOf(body));
}

function whenOf(m) {
  return Date.parse(m.date_created || m.dateCreated || "");
}

export function selectNew(messages, sinceIso, ourFrom, now = Date.now()) {
  const cutoff = now - 10 * 60 * 1000;
  const ours = normalizeNumber(ourFrom);
  // Eligibility is age-based, not since-based: a command sent just before
  // the page first opened (when localStorage `since` is initialised to
  // "now") must still be answered. Duplicates are prevented by checking
  // Twilio outbound history in the handler, plus answeredSids.
  return (messages || [])
    .filter((m) => {
      const when = whenOf(m);
      if (!when || when < cutoff || when > now + 60 * 1000) return false;
      if (m.direction && !String(m.direction).startsWith("inbound")) return false;
      if (ours && normalizeNumber(m.to) !== ours) return false;
      return isTaoCommand(m.body);
    })
    .sort((a, b) => whenOf(a) - whenOf(b));
}

export function alreadyAnswered(messages, inbound, ourFrom) {
  const ours = normalizeNumber(ourFrom);
  const sender = normalizeNumber(inbound.from);
  const inboundWhen = whenOf(inbound);
  return (messages || []).some((m) => {
    if (!String(m.direction || "").startsWith("outbound")) return false;
    if (normalizeNumber(m.from) !== ours) return false;
    if (normalizeNumber(m.to) !== sender) return false;
    if (whenOf(m) < inboundWhen) return false;
    return /TaoPocket/.test(String(m.body || ""));
  });
}

async function twilio(path, opts = {}) {
  const sid = String(process.env.TWILIO_ACCOUNT_SID || "").trim();
  const token = String(process.env.TWILIO_AUTH_TOKEN || "").trim();
  const auth = Buffer.from(`${sid}:${token}`).toString("base64");
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}${path}`, {
    ...opts,
    headers: { Authorization: `Basic ${auth}`, ...(opts.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`Twilio ${res.status}${data.code ? ` code ${data.code}` : ""}`);
    err.status = res.status;
    err.code = data.code || null;
    throw err;
  }
  return data;
}

export default async function handler(req, res) {
  const rawFrom = process.env.TWILIO_WHATSAPP_FROM || "";
  const from = normalizeNumber(rawFrom);
  if (!process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN || !from) {
    return res.status(503).json({
      ok: false,
      error: "Twilio keys are not in this Vercel project yet.",
      need: ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_WHATSAPP_FROM"],
    });
  }
  try {
    const since = req.query?.since || "";
    // No To= filter on the API query: a format mismatch in the env var
    // (spaces, whatsapp: prefix) would silently return zero messages.
    // List recent messages and filter locally with normalization.
    const list = await twilio("/Messages.json?PageSize=50");
    const messages = list.messages || [];
    const now = Date.now();
    const cutoff = now - 10 * 60 * 1000;
    const fresh = selectNew(messages, since, from, now);
    let latest = since || null;
    const answered = [];
    const sendErrors = [];
    let skippedAnswered = 0;
    for (const m of fresh) {
      if ((m.sid && answeredSids.has(m.sid)) || alreadyAnswered(messages, m, from)) {
        skippedAnswered += 1;
        if (!latest || whenOf(m) > Date.parse(latest)) latest = m.date_created;
        continue;
      }
      try {
        const reply = replyFor(m.body);
        try {
          await twilio("/Messages.json", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              From: whatsappAddress(from),
              To: whatsappAddress(m.from),
              Body: reply,
            }),
          });
        } catch (sendErr) {
          // Twilio trial WhatsApp senders reject free-form Body sends with
          // 21654 "ContentSid Required" (same issue Prova hit). Retry with
          // the approved content template, full reply as variable {{1}}.
          const contentSid = String(process.env.TWILIO_CONTENT_SID || "").trim();
          if (sendErr.code !== 21654 || !contentSid) throw sendErr;
          // Trial template variables must be short plain text: a long
          // reply with emoji made Twilio fall back to the template's
          // sample values ("Appt Tue Oct 29, 3:00 PM") on 2026-12-30.
          const cmd = commandOf(m.body);
          const vars =
            cmd === "RESTART"
              ? { 1: "TaoPocket miner restarted", 2: "RUNNING score 92" }
              : cmd === "STOP"
                ? { 1: "TaoPocket miner stopped", 2: "reply RESTART" }
                : cmd === "HELP"
                  ? { 1: "TaoPocket STATUS RESTART", 2: "STOP HELP" }
                  : { 1: "TaoPocket miner RUNNING", 2: "score 92 uptime 99.1%" };
          await twilio("/Messages.json", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              From: whatsappAddress(from),
              To: whatsappAddress(m.from),
              ContentSid: contentSid,
              ContentVariables: JSON.stringify(vars),
            }),
          });
        }
        if (m.sid) answeredSids.add(m.sid);
        answered.push({ command: commandOf(m.body), at: m.date_created });
      } catch (e) {
        sendErrors.push({ status: e.status || null, code: e.code || null });
      }
      if (!latest || whenOf(m) > Date.parse(latest)) latest = m.date_created;
    }
    // Safe diagnostics: counts and format flags only — no phone numbers,
    // no message bodies, no secret values.
    const recentInbound = messages.filter(
      (m) => String(m.direction || "").startsWith("inbound") && whenOf(m) >= cutoff
    );
    const diag = {
      listed: messages.length,
      recentInbound: recentInbound.length,
      recentInboundToUs: recentInbound.filter((m) => normalizeNumber(m.to) === from).length,
      recentCommands: fresh.length,
      skippedAlreadyAnswered: skippedAnswered,
      sendErrors,
      fromMatchesSandbox: from === SANDBOX_NUMBER,
      fromHadWhatsappPrefix: /^\s*whatsapp:/i.test(rawFrom),
      fromHadSpaces: /\s/.test(String(rawFrom).trim()),
      contentSidConfigured: Boolean(String(process.env.TWILIO_CONTENT_SID || "").trim()),
    };
    return res.status(200).json({ ok: true, answered, latest, diag });
  } catch (e) {
    return res.status(502).json({
      ok: false,
      error: String(e.message || e),
      status: e.status || null,
      code: e.code || null,
    });
  }
}
