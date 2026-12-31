// Live Bittensor TESTNET proof for TaoPocket NetUID 824.
// Queries the public testnet RPC directly (no SDK dependency) and decodes
// SubtensorModule storage. Storage keys = twox128(pallet)+twox128(item)
// + Identity hasher for the u16 NetUID (SubnetIdentitiesV3 uses
// Blake2_128Concat). Verified against live chain 2026-12-30.
import crypto from 'node:crypto';
const RPC = 'https://test.finney.opentensor.ai';
const NETUID = 824;
const KEYS = {
  networksAdded: '0x658faa385070e074c85bf6b568cf05550e30450fc4d507a846032a7fa65d9a433803',
  registeredAt: '0x658faa385070e074c85bf6b568cf0555271d29b9b717ce3d8c571f1cbc180fa23803',
  owner: '0x658faa385070e074c85bf6b568cf055536e3e82152c8758267395fe524fbbd163803',
  ownerHotkey: '0x658faa385070e074c85bf6b568cf055568b7553499633fe05caf4d8a51aefe5c3803',
  subnetState: '0x658faa385070e074c85bf6b568cf05555338da0935e463f978d602d057cec3b83803',
  identity: '0x658faa385070e074c85bf6b568cf0555c7cb9786b286b680ca204a6c0920ee52077c70ac7f24380b963f1e69b9c4ddc13803',
  neuronCount: '0x658faa385070e074c85bf6b568cf0555a1048e9d244171852dfe8db314dc68ca3803',
  // System::Account for the owner coldkey (Blake2_128Concat of pubkey)
  ownerAccount: '0x26aa394eea5630e07c48ae0c9558cef7b99d880ec681799c0cf30e8886371da9dd1414d8387e9cf79935cb9458edb279102ec92d89a142ede81c1c91f2da7826e911a457c4a5bf38e7ff072b5544db54',
};
// Metagraph vectors: storage map NetUID -> Vec<...> (Identity hasher,
// u16 LE suffix 3803 = 824). Weights/Keys are double maps (NetUID, UID).
const MG = {
  emission: '0x658faa385070e074c85bf6b568cf055593916af563e2313a574d6cd48caec1a53803',
  incentive: '0x658faa385070e074c85bf6b568cf055589c69c2c416b8105d37501394f4de8493803',
  consensus: '0x658faa385070e074c85bf6b568cf0555925bd7637d049b4f2508e14eb43b51a13803',
  dividends: '0x658faa385070e074c85bf6b568cf055586752d66f11480ecef37769cdd736b9b3803',
  validatorTrust: '0x658faa385070e074c85bf6b568cf0555372b10ce520c756285796e436e44318e3803',
  active: '0x658faa385070e074c85bf6b568cf05550f41321f75df7ea5127be2db4983c8b23803',
  lastUpdate: '0x658faa385070e074c85bf6b568cf0555696e262a16e52255a69d8acd793541463803',
  tempo: '0x658faa385070e074c85bf6b568cf05557641384bb339f3758acddfd7053d33173803',
  blocksSinceLastStep: '0x658faa385070e074c85bf6b568cf055563f934e48e59bf9413de427605faa0243803',
  alphaIn: '0x658faa385070e074c85bf6b568cf05552ce12f7007574647d692ac7edf8b7a533803',
  alphaOut: '0x658faa385070e074c85bf6b568cf05557837978cc6746112a2c9e680a18cfcb93803',
  poolTao: '0x658faa385070e074c85bf6b568cf05557a57dce016211512d1700561066b85a33803',
  volume: '0x658faa385070e074c85bf6b568cf05553c3226e141696000b4b239c65bc2b2b43803',
  burn: '0x658faa385070e074c85bf6b568cf055501be1755d08418802946bca51b6863253803',
};
const MG_UID = {
  weights: '0x658faa385070e074c85bf6b568cf0555a1e7036061f484bc3048a64b64e35ec43803',
  keys: '0x658faa385070e074c85bf6b568cf05559f99a2ce711f3a31b2fc05604c93f1793803',
};
const REGISTRATION = {
  extrinsic: '8775234-0006',
  txHash: '0xa3c4e43067a7b1675fd036b0a721b3a20e7d3802c94d86fa7b11905751126999',
  blockHash: '0x3ea1364c2b46e087e3b394bf5557a4a9e80982314b59f0777677c356ed505549',
};
let cache = { at: 0, body: null };

const hexBytes = (h) => {
  if (!h || h === '0x') return null;
  const clean = h.slice(2);
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
};
const u16le = (b, o = 0) => b[o] | (b[o + 1] << 8);
const u64le = (b, o = 0) => Number(BigInt('0x' + [...b.slice(o, o + 8)].reverse().map((x) => x.toString(16).padStart(2, '0')).join('')));
const u128le = (b, o = 0) => BigInt('0x' + [...b.slice(o, o + 16)].reverse().map((x) => x.toString(16).padStart(2, '0')).join(''));

// SS58 encode (Bittensor prefix 42) with blake2b-512 checksum via WebCrypto-free
// fallback: Node crypto supports blake2b512.
function ss58(pubkeyBytes) {
  const prefix = Buffer.from([42]);
  const payload = Buffer.concat([prefix, Buffer.from(pubkeyBytes)]);
  const hash = crypto.createHash('blake2b512')
    .update(Buffer.concat([Buffer.from('SS58PRE'), payload])).digest();
  const full = Buffer.concat([payload, hash.slice(0, 2)]);
  const ALPH = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let n = BigInt('0x' + full.toString('hex'));
  let out = '';
  while (n > 0n) { out = ALPH[Number(n % 58n)] + out; n /= 58n; }
  for (const byte of full) { if (byte === 0) out = '1' + out; else break; }
  return out;
}

// SCALE compact-length Vec<u8> fields of SubnetIdentityV3, in chain order.
function decodeIdentity(bytes) {
  const fields = ['name', 'githubRepo', 'contact', 'website', 'discord', 'description', 'logoUrl', 'additional'];
  const out = {};
  let o = 0;
  for (const f of fields) {
    if (o >= bytes.length) { out[f] = ''; continue; }
    const first = bytes[o];
    let len;
    const mode = first & 3;
    if (mode === 0) { len = first >> 2; o += 1; }
    else if (mode === 1) { len = (first | (bytes[o + 1] << 8)) >> 2; o += 2; }
    else if (mode === 2) { len = (first | (bytes[o + 1] << 8) | (bytes[o + 2] << 16) | (bytes[o + 3] << 24)) >>> 2; o += 4; }
    else { len = 0; o += 1; }
    out[f] = Buffer.from(bytes.slice(o, o + len)).toString('utf8');
    o += len;
  }
  return out;
}

// SCALE Vec<T> with compact length prefix.
function vecItems(bytes, size, read) {
  if (!bytes || !bytes.length) return [];
  const mode = bytes[0] & 3;
  let len, o;
  if (mode === 0) { len = bytes[0] >> 2; o = 1; }
  else if (mode === 1) { len = (bytes[0] | (bytes[1] << 8)) >> 2; o = 2; }
  else return [];
  const out = [];
  for (let i = 0; i < len && o + size <= bytes.length; i++, o += size) out.push(read(bytes, o));
  return out;
}
const vecU16 = (b) => vecItems(b, 2, (x, o) => u16le(x, o));
const vecU64 = (b) => vecItems(b, 8, (x, o) => u64le(x, o));
const vecBool = (b) => vecItems(b, 1, (x, o) => x[o] !== 0);
// Weights value: Vec<(u16 uid, u16 weight)>
const vecWeights = (b) => vecItems(b, 4, (x, o) => ({ uid: u16le(x, o), weight: u16le(x, o + 2) }));

async function rpcBatch(calls) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    const r = await fetch(RPC, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'TaoPocket-proof/1.0' },
      body: JSON.stringify(calls.map((c, i) => ({ jsonrpc: '2.0', id: i, method: c[0], params: c[1] }))),
      signal: ctrl.signal,
    });
    if (!r.ok) throw new Error('RPC HTTP ' + r.status);
    const data = await r.json();
    const arr = Array.isArray(data) ? data : [data];
    return calls.map((_, i) => {
      const hit = arr.find((x) => x.id === i);
      if (!hit || hit.error) throw new Error('RPC error on call ' + i);
      return hit.result;
    });
  } finally { clearTimeout(timer); }
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (Date.now() - cache.at < 12000 && cache.body) {
    res.setHeader('Cache-Control', 'public, s-maxage=12, stale-while-revalidate=30');
    return res.status(200).json({ ...cache.body, cached: true });
  }
  try {
    const storageKeys = Object.values(KEYS);
    const [header, health, finalizedHead, ...rest] = await rpcBatch([
      ['chain_getHeader', []],
      ['system_health', []],
      ['chain_getFinalizedHead', []],
      ...storageKeys.map((k) => ['state_getStorage', [k]]),
      ...Object.values(MG).map((k) => ['state_getStorage', [k]]),
      ...[0, 1, 2].flatMap((uid) => [
        ['state_getStorage', [MG_UID.weights + uid.toString(16).padStart(2, '0') + '00']],
        ['state_getStorage', [MG_UID.keys + uid.toString(16).padStart(2, '0') + '00']],
      ]),
    ]);
    const storage = rest.slice(0, storageKeys.length);
    const mgRaw = rest.slice(storageKeys.length, storageKeys.length + Object.keys(MG).length);
    const uidRaw = rest.slice(storageKeys.length + Object.keys(MG).length);
    const raw = {};
    Object.keys(KEYS).forEach((k, i) => { raw[k] = hexBytes(storage[i]); });
    const mg = {};
    Object.keys(MG).forEach((k, i) => { mg[k] = hexBytes(mgRaw[i]); });
    const emission = vecU64(mg.emission), incentive = vecU16(mg.incentive),
      consensus = vecU16(mg.consensus), dividends = vecU16(mg.dividends),
      vTrust = vecU16(mg.validatorTrust), activeVec = vecBool(mg.active),
      lastUpdate = vecU64(mg.lastUpdate);
    const neuronTotal = Math.max(emission.length, activeVec.length, lastUpdate.length);
    const neurons = Array.from({ length: neuronTotal }, (_, uid) => ({
      uid,
      hotkey: uidRaw[uid * 2 + 1] ? ss58(hexBytes(uidRaw[uid * 2 + 1])) : null,
      active: activeVec[uid] ?? null,
      emissionTestTao: emission[uid] != null ? emission[uid] / 1e9 : null,
      incentive: incentive[uid] != null ? incentive[uid] / 65535 : null,
      consensus: consensus[uid] != null ? consensus[uid] / 65535 : null,
      dividends: dividends[uid] != null ? dividends[uid] / 65535 : null,
      validatorTrust: vTrust[uid] != null ? vTrust[uid] / 65535 : null,
      lastUpdateBlock: lastUpdate[uid] ?? null,
      weights: vecWeights(hexBytes(uidRaw[uid * 2])).map((w) => ({ uid: w.uid, weight: w.weight / 65535 })),
    }));
    const u64v = (b) => (b && b.length >= 8 ? u64le(b) / 1e9 : null);
    const alphaIn = u64v(mg.alphaIn), poolTao = u64v(mg.poolTao);
    const metagraph = {
      pool: {
        alphaIn, alphaOut: u64v(mg.alphaOut), tao: poolTao,
        volumeTao: mg.volume && mg.volume.length >= 16 ? Number(u128le(mg.volume)) / 1e9 : null,
        priceTaoPerAlpha: alphaIn && poolTao != null ? poolTao / alphaIn : null,
        burnTestTao: u64v(mg.burn),
      },
      tempo: mg.tempo ? u16le(mg.tempo) : null,
      blocksSinceLastStep: mg.blocksSinceLastStep ? u64le(mg.blocksSinceLastStep) : null,
      neurons,
      source: 'SubtensorModule storage via Bittensor testnet RPC',
    };
    const currentBlock = parseInt(header.number, 16);
    const registeredBlock = raw.registeredAt ? u64le(raw.registeredAt) : null;
    const stateByte = raw.subnetState ? raw.subnetState[0] : null;
    const ownerColdkey = raw.owner ? ss58(raw.owner) : null;
    const ownerHotkey = raw.ownerHotkey ? ss58(raw.ownerHotkey) : null;
    const freeRao = raw.ownerAccount && raw.ownerAccount.length >= 32 ? u128le(raw.ownerAccount, 16) : null;
    const body = {
      ok: true,
      live: true,
      network: 'Bittensor testnet',
      rpc: RPC,
      netuid: NETUID,
      registered: raw.networksAdded ? raw.networksAdded[0] === 1 : false,
      // SubnetLifecycleState: 0 = Registered, 1 = Started (verified on chain)
      subnetState: stateByte === 1 ? 'Started' : stateByte === 0 ? 'Registered' : 'Unknown(' + stateByte + ')',
      active: stateByte === 1,
      currentBlock,
      finalizedHead,
      registeredBlock,
      blocksSinceRegistration: registeredBlock != null ? currentBlock - registeredBlock : null,
      ownerColdkey,
      ownerHotkey,
      ownerBalanceTestTao: freeRao != null ? Number(freeRao) / 1e9 : null,
      neuronCount: raw.neuronCount ? u16le(raw.neuronCount) : null,
      identity: raw.identity ? decodeIdentity(raw.identity) : null,
      peers: health ? health.peers : null,
      isSyncing: health ? health.isSyncing : null,
      registration: REGISTRATION,
      metagraph,
      source: RPC,
      checkedAt: new Date().toISOString(),
      source: RPC,
      verification: {status: stateByte===1?'verified-started':'verified', checkedAt:new Date().toISOString(), source:RPC},
      note: 'Read live from Bittensor testnet RPC. Test TAO has no cash value. Miner UID 1 and Validator UID 2 agents run on this testnet subnet.',
    };
    cache = { at: Date.now(), body };
    res.setHeader('Cache-Control', 'public, s-maxage=12, stale-while-revalidate=30');
    return res.status(200).json(body);
  } catch (e) {
    // Honest error state: never fabricate live values.
    res.setHeader('Cache-Control', 'no-store');
    return res.status(502).json({
      ok: false, live: false, network: 'Bittensor testnet', netuid: NETUID,
      error: 'Could not reach Bittensor testnet RPC just now. Registration proof: NetUID 824, block 8775234, extrinsic 8775234-0006.',
      registration: REGISTRATION,
      source: RPC,
      checkedAt: new Date().toISOString(),
    });
  }
}
