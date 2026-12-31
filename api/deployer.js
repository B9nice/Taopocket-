// Real testnet deployment path — user signs, TaoPocket never custodies keys.
// This endpoint only reads chain state for a PUBLIC coldkey/hotkey the user
// pastes (balance, live registration cost, rate limit) and returns the exact
// btcli commands the user runs in their own wallet to register + start a
// subnet. It cannot spend, register, or sign anything. POST is refused:
// there is no server-side registration and no approval token that changes that.
import crypto from "node:crypto";

const RPC = "https://test.finney.opentensor.ai";
const PREFIX = "658faa385070e074c85bf6b568cf0555"; // twox128("SubtensorModule")
const K = {
  networkRateLimit: "0x" + PREFIX + "9432d347db1cb70ce515b7a097bb84d9",
  totalNetworks: "0x" + PREFIX + "5f3bb7bcd0a076a48abf8c256d221721",
  // SubnetOwner map: twox128(item) + identity(netuid u16 LE)
  subnetOwnerPrefix: PREFIX + "36e3e82152c8758267395fe524fbbd16",
  subnetOwnerHotkeyPrefix: PREFIX + "68b7553499633fe05caf4d8a51aefe5c",
  systemAccountPrefix: "26aa394eea5630e07c48ae0c9558cef7" + "b99d880ec681799c0cf30e8886371da9",
};
export const OWNER_COLDKEY = "5CRvXCyHsoDaeay4p7QG9cjTLfUBSJUqcrJJbNyhPqki5hVB";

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
const u64le = (h) => { const b = hexBytes(h); return b ? Number(BigInt("0x" + [...b.slice(0, 8)].reverse().map((x) => x.toString(16).padStart(2, "0")).join(""))) : null; };
const toHex = (bytes) => [...bytes].map((x) => x.toString(16).padStart(2, "0")).join("");

// --- blake2b with variable digest length (for Blake2_128Concat storage keys)
const IV = [0x6a09e667f3bcc908n,0xbb67ae8584caa73bn,0x3c6ef372fe94f82bn,0xa54ff53a5f1d36f1n,0x510e527fade682d1n,0x9b05688c2b3e6c1fn,0x1f83d9abfb41bd6bn,0x5be0cd19137e2179n];
const SIGMA = [[0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15],[14,10,4,8,9,15,13,6,1,12,0,2,11,7,5,3],[11,8,12,0,5,2,15,13,10,14,3,6,7,1,9,4],[7,9,3,1,13,12,11,14,2,6,5,10,4,0,15,8],[9,0,5,7,2,4,10,15,14,1,11,12,6,8,3,13],[2,12,6,10,0,11,8,3,4,13,7,5,15,14,1,9],[12,5,1,15,14,13,4,10,0,7,6,3,9,2,8,11],[13,11,7,14,12,1,3,9,5,0,15,4,8,6,2,10],[6,15,14,9,11,3,0,8,12,2,13,7,1,4,10,5],[10,2,8,4,7,6,1,5,15,11,9,14,3,12,13,0],[0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15],[14,10,4,8,9,15,13,6,1,12,0,2,11,7,5,3]];
const M64 = (1n << 64n) - 1n;
const rotr = (x, n) => ((x >> BigInt(n)) | (x << BigInt(64 - n))) & M64;
export function blake2b(input, outLen) {
  const h = [...IV]; h[0] ^= 0x01010000n ^ BigInt(outLen);
  const buf = new Uint8Array(128); let bufLen = 0, total = 0n;
  const compress = (block, bytes, last) => {
    const m = []; for (let i = 0; i < 16; i++) { let v = 0n; for (let j = 7; j >= 0; j--) v = (v << 8n) | BigInt(block[i * 8 + j]); m.push(v); }
    const v = [...h, ...IV]; v[12] ^= bytes & M64; v[13] ^= (bytes >> 64n) & M64; if (last) v[14] = ~v[14] & M64;
    const G = (a, b, c, d, x, y) => { v[a] = (v[a] + v[b] + x) & M64; v[d] = rotr(v[d] ^ v[a], 32); v[c] = (v[c] + v[d]) & M64; v[b] = rotr(v[b] ^ v[c], 24); v[a] = (v[a] + v[b] + y) & M64; v[d] = rotr(v[d] ^ v[a], 16); v[c] = (v[c] + v[d]) & M64; v[b] = rotr(v[b] ^ v[c], 63); };
    for (let r = 0; r < 12; r++) { const s = SIGMA[r]; G(0,4,8,12,m[s[0]],m[s[1]]); G(1,5,9,13,m[s[2]],m[s[3]]); G(2,6,10,14,m[s[4]],m[s[5]]); G(3,7,11,15,m[s[6]],m[s[7]]); G(0,5,10,15,m[s[8]],m[s[9]]); G(1,6,11,12,m[s[10]],m[s[11]]); G(2,7,8,13,m[s[12]],m[s[13]]); G(3,4,9,14,m[s[14]],m[s[15]]); }
    for (let i = 0; i < 8; i++) h[i] ^= v[i] ^ v[i + 8];
  };
  for (const byte of input) { if (bufLen === 128) { total += 128n; compress(buf, total, false); bufLen = 0; } buf[bufLen++] = byte; }
  total += BigInt(bufLen); buf.fill(0, bufLen); compress(buf, total, true);
  const out = new Uint8Array(outLen);
  for (let i = 0; i < outLen; i++) out[i] = Number((h[i >> 3] >> BigInt((i & 7) * 8)) & 0xffn);
  return out;
}

// --- SS58 (Bittensor prefix 42) decode + checksum, public addresses only
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function ss58Decode(addr) {
  const s = String(addr || "").trim();
  if (!/^[1-9A-HJ-NP-Za-km-z]{46,50}$/.test(s)) return null;
  let n = 0n;
  for (const c of s) { const i = B58.indexOf(c); if (i < 0) return null; n = n * 58n + BigInt(i); }
  let hex = n.toString(16); if (hex.length % 2) hex = "0" + hex;
  const bytes = hexBytes("0x" + hex);
  if (!bytes || bytes.length !== 35 || bytes[0] !== 42) return null;
  const payload = bytes.slice(0, 33), checksum = bytes.slice(33);
  const hash = crypto.createHash("blake2b512").update(Buffer.from("SS58PRE")).update(payload).digest();
  if (hash[0] !== checksum[0] || hash[1] !== checksum[1]) return null;
  return payload.slice(1); // 32-byte public key
}
export function ss58Encode(pubkey) {
  const payload = new Uint8Array(33); payload[0] = 42; payload.set(pubkey, 1);
  const hash = crypto.createHash("blake2b512").update(Buffer.from("SS58PRE")).update(payload).digest();
  const full = new Uint8Array(35); full.set(payload); full[33] = hash[0]; full[34] = hash[1];
  let n = BigInt("0x" + toHex(full)), out = "";
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  return out;
}
export function accountKey(pubkey) {
  return "0x" + K.systemAccountPrefix + toHex(blake2b(pubkey, 16)) + toHex(pubkey);
}
const safeName = (v, dflt) => {
  const s = String(v || "").trim();
  return /^[A-Za-z0-9_-]{1,32}$/.test(s) ? s : dflt;
};

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "POST") {
    return res.status(405).json({
      ok: false,
      error: "TaoPocket cannot register a subnet for you and holds no keys. Registration is signed by your own coldkey with btcli (commands from GET). No server approval token changes that.",
    });
  }
  try {
    const q = req.query || {};
    const name = String(q.name || "").trim();
    const nameValid = name ? (/^[A-Za-z0-9 ]{2,32}$/.test(name) && /[A-Za-z]/.test(name)) : null;
    const coldkey = String(q.coldkey || "").trim();
    const hotkey = String(q.hotkey || "").trim();
    const coldPub = coldkey ? ss58Decode(coldkey) : null;
    const hotPub = hotkey ? ss58Decode(hotkey) : null;
    if (coldkey && !coldPub) return res.status(400).json({ ok: false, error: "Coldkey is not a valid Bittensor SS58 public address (prefix 42). Paste the public address only — never a seed phrase." });
    if (hotkey && !hotPub) return res.status(400).json({ ok: false, error: "Hotkey is not a valid Bittensor SS58 public address (prefix 42). Paste the public address only — never a seed phrase." });
    if (coldPub && hotPub && toHex(coldPub) === toHex(hotPub)) return res.status(400).json({ ok: false, error: "Coldkey and hotkey are the same address. The subnet owner hotkey must be a different key from the coldkey." });

    // Verify a registered NetUID belongs to the pasted coldkey (post-signing proof)
    const verifyNetuid = q.verifyNetuid != null && q.verifyNetuid !== "" ? Number(q.verifyNetuid) : null;
    if (verifyNetuid != null) {
      if (!Number.isInteger(verifyNetuid) || verifyNetuid < 0 || verifyNetuid > 65535) return res.status(400).json({ ok: false, error: "verifyNetuid must be an integer 0-65535." });
      const le = verifyNetuid.toString(16).padStart(4, "0").match(/../g).reverse().join("");
      const [ownerRaw, hotRaw, header] = await Promise.all([
        rpc("state_getStorage", ["0x" + K.subnetOwnerPrefix + le]),
        rpc("state_getStorage", ["0x" + K.subnetOwnerHotkeyPrefix + le]),
        rpc("chain_getHeader", []),
      ]);
      const ownerBytes = hexBytes(ownerRaw), hotBytes = hexBytes(hotRaw);
      const owner = ownerBytes && ownerBytes.length >= 32 ? ss58Encode(ownerBytes.slice(0, 32)) : null;
      const ownerHotkey = hotBytes && hotBytes.length >= 32 ? ss58Encode(hotBytes.slice(0, 32)) : null;
      return res.status(200).json({
        ok: true, network: "Bittensor testnet", verifyNetuid,
        registered: Boolean(owner), owner, ownerHotkey,
        matchesColdkey: coldkey ? owner === coldkey : null,
        currentBlock: parseInt(header.number, 16),
        checkedAt: new Date().toISOString(), source: RPC,
        note: owner ? "Owner read live from SubtensorModule.SubnetOwner storage." : "No owner on chain for this NetUID yet — registration has not landed or the NetUID is wrong.",
      });
    }

    const balancePub = coldPub || ss58Decode(OWNER_COLDKEY);
    const [header, account, rateRaw, totalRaw] = await Promise.all([
      rpc("chain_getHeader", []),
      rpc("state_getStorage", [accountKey(balancePub)]),
      rpc("state_getStorage", [K.networkRateLimit]),
      rpc("state_getStorage", [K.totalNetworks]),
    ]);
    const rateLimitBlocks = u64le(rateRaw);
    const totalNetworks = (() => { const b = hexBytes(totalRaw); return b ? b[0] + (b[1] << 8) : null; })();
    const currentBlock = parseInt(header.number, 16);
    const bytes = hexBytes(account);
    const freeRao = bytes && bytes.length >= 32 ? u128le(bytes, 16) : (coldPub ? 0n : null);
    const balance = freeRao != null ? Number(freeRao) / 1e9 : null;
    let cost = null;
    try {
      const raw = await rpc("state_call", ["SubnetRegistrationRuntimeApi_get_network_registration_cost", "0x"]);
      const b = hexBytes(raw);
      if (b && b.length >= 8) cost = Number(BigInt("0x" + [...b.slice(0, 8)].reverse().map((x) => x.toString(16).padStart(2, "0")).join(""))) / 1e9;
    } catch { /* cost stays null, reported honestly */ }

    const walletName = safeName(q.wallet, "my_coldkey");
    const hotkeyName = safeName(q.hotkeyName, "default");
    const affordable = cost != null && balance != null ? balance > cost + 0.01 : null;
    const usingOwnWallet = Boolean(coldPub);
    const ready = Boolean(usingOwnWallet && affordable && nameValid !== false);
    const commands = {
      checkCost: "btcli query subnet-registration-cost --network test --json",
      dryRun: `btcli tx register-subnet --network test -w ${walletName} -H ${hotkeyName} --dry-run`,
      register: `btcli tx register-subnet --network test -w ${walletName} -H ${hotkeyName}`,
      start: `btcli tx start-call --network test -w ${walletName} --netuid <NETUID_FROM_REGISTER_OUTPUT>`,
    };
    const out = {
      ok: true, network: "Bittensor testnet", netuid: 824,
      currentBlock, totalNetworks, rateLimitBlocks,
      name: name || null, nameValid,
      registrationCostTestTao: cost,
      // Back-compat fields (TaoPocket owner) + per-user fields
      ownerBalanceTestTao: usingOwnWallet ? null : balance,
      coldkey: coldkey || null, hotkey: hotkey || null,
      balanceTestTao: balance, balanceFor: usingOwnWallet ? "your coldkey" : "TaoPocket owner coldkey (paste yours for your balance)",
      affordable,
      ready,
      dryRun: !usingOwnWallet
        ? "Paste your public coldkey to check your own balance. Cost below is live."
        : ready
          ? "READY TO SIGN: live checks pass. Run the dry-run, then register with your own coldkey. Cost is a sunk lock into the subnet pool, not a refundable deposit."
          : "NOT READY: see checks. Do not sign yet.",
      checks: [
        { id: "coldkey", label: "Your public coldkey pasted (no seed phrase)", pass: usingOwnWallet, value: coldkey || "not provided" },
        { id: "cost", label: "Live registration cost read from chain", pass: cost != null, value: cost != null ? cost + " test TAO" : null },
        { id: "balance", label: "Coldkey balance covers cost + fees", pass: affordable, value: balance != null ? balance + " test TAO" : null },
        { id: "name", label: "Subnet name valid", pass: nameValid, value: name || "not provided (identity is set after registration)" },
        { id: "rateLimit", label: "Per-coldkey rate limit", pass: null, value: rateLimitBlocks != null ? "one registration per " + rateLimitBlocks + " blocks per coldkey — the dry-run catches a blocked window before you spend" : null },
        { id: "approval", label: "You approve the spend in your own wallet", pass: false, value: "btcli asks for your coldkey password + confirmation; TaoPocket never sees either" },
      ],
      commands,
      signing: "You sign with your own coldkey via btcli. TaoPocket holds no keys, cannot spend, and never asks for a seed phrase or password. Testnet only (--network test); test TAO has no cash value. Mainnet registration is a different, expensive lock and is not offered here.",
      checkedAt: new Date().toISOString(), source: RPC,
    };
    return res.status(200).json(out);
  } catch (e) {
    return res.status(502).json({ ok: false, error: "Testnet RPC unreachable: " + e.message });
  }
}
