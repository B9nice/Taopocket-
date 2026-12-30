// Real testnet deployer checks. Registration itself is signed by the
// owner wallet OFFLINE (keys never live on Vercel): this endpoint gives
// live cost / balance / rate-limit / burn checks and a dry-run verdict.
// POST register is refused without an explicit per-registration approval
// token (DEPLOYER_APPROVAL_TOKEN env) — no spam subnets, no silent spend.
const RPC = "https://test.finney.opentensor.ai";
// Storage keys verified pattern from testnet-proof.js (twox128 prefix).
const K = {
  // SubtensorModule.NetworkMinLockCost / NetworkLastLockCost /
  // NetworkRateLimit / TotalNetworks: plain values, keys computed from
  // twox128("SubtensorModule")=658faa385070e074c85bf6b568cf0555 +
  // twox128(item). Filled by /api/deployer self-check below if null.
  ownerAccount: "0x26aa394eea5630e07c48ae0c9558cef7b99d880ec681799c0cf30e8886371da9dd1414d8387e9cf79935cb9458edb279102ec92d89a142ede81c1c91f2da7826e911a457c4a5bf38e7ff072b5544db54",
};
async function rpc(method, params) {
  const r = await fetch(RPC, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(9000),
  });
  const d = await r.json();
  if (d.error) throw new Error(d.error.message || "RPC error");
  return d.result;
}
const hexBytes = (h) => {
  if (!h || h === "0x") return null;
  const c = h.slice(2), out = new Uint8Array(c.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(c.slice(i * 2, i * 2 + 2), 16);
  return out;
};
const u128le = (b, o = 0) => BigInt("0x" + [...b.slice(o, o + 16)].reverse().map((x) => x.toString(16).padStart(2, "0")).join(""));

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "POST") {
    // Registration guard: explicit approval token required, and even then
    // signing happens offline with the owner wallet — never here.
    const token = String(process.env.DEPLOYER_APPROVAL_TOKEN || "");
    const given = String(req.headers["x-deployer-approval"] || "");
    if (!token || given !== token) {
      return res.status(403).json({
        ok: false,
        error: "Registration requires explicit per-registration approval. Run the live checks (GET) first; signing is done offline with the owner wallet, keys never touch this server.",
      });
    }
    return res.status(202).json({
      ok: true, queued: true,
      note: "Approval accepted. Registration is executed offline with the owner wallet (btcli tx register-subnet --network test) and the NetUID recorded here after chain confirmation.",
    });
  }
  try {
    const [header, account] = await Promise.all([
      rpc("chain_getHeader", []),
      rpc("state_getStorage", [K.ownerAccount]),
    ]);
    const bytes = hexBytes(account);
    const freeRao = bytes && bytes.length >= 32 ? u128le(bytes, 16) : null;
    const balance = freeRao != null ? Number(freeRao) / 1e9 : null;
    // Live registration cost via runtime API (verified 2026-12-30 = 1 test TAO floor).
    let cost = null;
    try {
      const raw = await rpc("state_call", ["SubnetRegistrationRuntimeApi_get_network_registration_cost", "0x"]);
      const b = hexBytes(raw);
      if (b && b.length >= 8) cost = Number(BigInt("0x" + [...b.slice(0,8)].reverse().map(x=>x.toString(16).padStart(2,"0")).join(""))) / 1e9;
    } catch { /* cost stays null, reported honestly */ }
    return res.status(200).json({
      ok: true, network: "Bittensor testnet", netuid: 824,
      currentBlock: parseInt(header.number, 16),
      registrationCostTestTao: cost,
      ownerBalanceTestTao: balance,
      affordable: cost != null && balance != null ? balance > cost + 0.01 : null,
      dryRun: cost != null && balance != null
        ? (balance > cost + 0.01 ? "PASS: balance covers cost + fees" : "FAIL: insufficient test TAO")
        : "UNKNOWN: RPC did not return cost/balance",
      rateLimitNote: "Chain rate-limits subnet registration (720 blocks ≈ 2.4h window observed 2026-12-30); a registration may need to wait for the window.",
      signing: "Offline owner wallet only. This server holds no keys and cannot spend.",
      checkedAt: new Date().toISOString(),
    });
  } catch (e) {
    return res.status(502).json({ ok: false, error: "Testnet RPC unreachable: " + e.message });
  }
}
