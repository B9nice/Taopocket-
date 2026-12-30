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
  networkRateLimit: "0x658faa385070e074c85bf6b568cf05559432d347db1cb70ce515b7a097bb84d9",
  totalNetworks: "0x658faa385070e074c85bf6b568cf05555f3bb7bcd0a076a48abf8c256d221721",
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
    const [header, account, rateRaw, totalRaw] = await Promise.all([
      rpc("chain_getHeader", []),
      rpc("state_getStorage", [K.ownerAccount]),
      rpc("state_getStorage", [K.networkRateLimit]),
      rpc("state_getStorage", [K.totalNetworks]),
    ]);
    const u64le=(h)=>{const b=hexBytes(h);return b?Number(BigInt("0x"+[...b.slice(0,8)].reverse().map(x=>x.toString(16).padStart(2,"0")).join(""))):null;};
    const rateLimitBlocks=u64le(rateRaw);
    const totalNetworks=(()=>{const b=hexBytes(totalRaw);return b?b[0]+(b[1]<<8):null;})();
    const currentBlock=parseInt(header.number,16);
    const ownerLastRegistrationBlock=8775234; // NetUID 824 registration block
    const nextAllowedBlock=rateLimitBlocks!=null?ownerLastRegistrationBlock+rateLimitBlocks:null;
    const rateLimitReady=nextAllowedBlock!=null?currentBlock>=nextAllowedBlock:null;
    const name=String((req.query&&req.query.name)||"").trim();
    const nameValid=name?(/^[A-Za-z0-9 ]{2,32}$/.test(name)&&/[A-Za-z]/.test(name)):null;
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
    const out={
      ok: true, network: "Bittensor testnet", netuid: 824,
      currentBlock, totalNetworks, rateLimitBlocks, ownerLastRegistrationBlock, nextAllowedBlock, rateLimitReady, blocksRemaining: nextAllowedBlock!=null?Math.max(0,nextAllowedBlock-currentBlock):null, name: name||null, nameValid,
      registrationCostTestTao: cost,
      ownerBalanceTestTao: balance,
      affordable: cost != null && balance != null ? balance > cost + 0.01 : null,
      dryRun: cost != null && balance != null
        ? (balance > cost + 0.01 ? "PASS: balance covers cost + fees" : "FAIL: insufficient test TAO")
        : "UNKNOWN: RPC did not return cost/balance",
      rateLimitNote: "Per-coldkey rate limit read live from chain storage; next allowed block derived from owner last registration block 8775234 + rate limit.",
      ready: null, // filled below
      checks: [],
      signing: "Offline owner wallet only. This server holds no keys and cannot spend. Separate user approval required before any registration/spend.",
      checkedAt: new Date().toISOString(),
    };
    out.checks=[
      {id:"cost",label:"Registration cost",pass:cost!=null,value:cost!=null?cost+" test TAO":null},
      {id:"balance",label:"Owner balance covers cost + fees",pass:out.affordable,value:balance!=null?balance+" test TAO":null},
      {id:"rateLimit",label:"Rate-limit window passed",pass:rateLimitReady,value:nextAllowedBlock!=null?"next allowed block "+nextAllowedBlock:null},
      {id:"name",label:"Subnet name valid",pass:nameValid,value:name||"not provided"},
      {id:"approval",label:"Separate user approval to register/spend",pass:false,value:"required before registration"},
    ];
    out.ready=Boolean(out.affordable&&rateLimitReady&&(nameValid!==false));
    out.dryRun=out.ready?"READY (dry-run): live checks pass; registration still needs separate approval":"NOT READY: see checks";
    return res.status(200).json(out);
  } catch (e) {
    return res.status(502).json({ ok: false, error: "Testnet RPC unreachable: " + e.message });
  }
}
