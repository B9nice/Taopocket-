// TaoPocket miner pairing + agent channel for new UIDs (NetUID 824).
// POST {action:"pair", hotkey, coldkey?, name?} -> one-time token +
//   Telegram link code (hotkey must be registered on chain first).
// POST {action:"heartbeat", hotkey, token, answer?, challengeId?,
//   latencyMs?} -> miner status + next validator challenge.
// GET  ?hotkey= -> public miner status. GET (no params) -> registry.
// No wallet keys/mnemonics are accepted or stored, ever.
import { pairMiner, minerHeartbeat, readMiner, listMiners, sweepMiners } from "./_miners.js";

async function body(req) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) return req.body;
  let raw = "";
  if (Buffer.isBuffer(req.body)) raw = req.body.toString("utf8");
  else if (typeof req.body === "string") raw = req.body;
  else { const c = []; for await (const x of req) c.push(Buffer.isBuffer(x) ? x : Buffer.from(x)); raw = Buffer.concat(c).toString("utf8"); }
  return raw ? JSON.parse(raw) : {};
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (req.method === "GET") {
      await sweepMiners().catch(() => {});
      const hotkey = req.query?.hotkey;
      if (hotkey) {
        const miner = await readMiner(hotkey);
        return miner ? res.status(200).json({ ok: true, miner })
          : res.status(404).json({ ok: false, error: "Miner not paired yet. Pair it in the Mine tab." });
      }
      const miners = await listMiners();
      return res.status(200).json({ ok: true, netuid: 824, count: miners.length, miners });
    }
    if (req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      return res.status(405).json({ ok: false, error: "Method not allowed." });
    }
    const b = await body(req).catch(() => ({}));
    if (b.action === "pair") {
      const out = await pairMiner(b);
      return res.status(200).json({ ok: true, ...out,
        note: "Token shown once — only its hash is stored. Put it in the agent env on YOUR server. TaoPocket never holds your wallet keys." });
    }
    if (b.action === "heartbeat") {
      const token = b.token || String(req.headers?.authorization || "").replace(/^Bearer\s+/i, "");
      const out = await minerHeartbeat({ ...b, token });
      return res.status(200).json({ ok: true, ...out });
    }
    return res.status(400).json({ ok: false, error: "Unknown action. Use pair or heartbeat." });
  } catch (e) {
    return res.status(Number(e?.status) || 503).json({
      ok: false, code: e?.code || "miners_unavailable",
      error: e?.message || "Miner registry is unavailable right now." });
  }
}
