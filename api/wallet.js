// Real testnet wallet check: balance + NetUID 824 registration + emission.
// Public addresses only. This server never receives mnemonics/private keys.
import crypto from 'node:crypto';
const RPC='https://test.finney.opentensor.ai', NETUID=824;
const ACCOUNT_PREFIX='26aa394eea5630e07c48ae0c9558cef7b99d880ec681799c0cf30e8886371da9';
const KEYS_PREFIX='658faa385070e074c85bf6b568cf05559f99a2ce711f3a31b2fc05604c93f1793803';
const EMISSION_KEY='0x658faa385070e074c85bf6b568cf055593916af563e2313a574d6cd48caec1a53803';
const BURN_KEY='0x658faa385070e074c85bf6b568cf055501be1755d08418802946bca51b6863253803';
const ALPH='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
// Blake2b variable output (for Blake2_128Concat storage keys)
const IV=[0x6a09e667f3bcc908n,0xbb67ae8584caa73bn,0x3c6ef372fe94f82bn,0xa54ff53a5f1d36f1n,0x510e527fade682d1n,0x9b05688c2b3e6c1fn,0x1f83d9abfb41bd6bn,0x5be0cd19137e2179n];
const SIGMA=[[0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15],[14,10,4,8,9,15,13,6,1,12,0,2,11,7,5,3],[11,8,12,0,5,2,15,13,10,14,3,6,7,1,9,4],[7,9,3,1,13,12,11,14,2,6,5,10,4,0,15,8],[9,0,5,7,2,4,10,15,14,1,11,12,6,8,3,13],[2,12,6,10,0,11,8,3,4,13,7,5,15,14,1,9],[12,5,1,15,14,13,4,10,0,7,6,3,9,2,8,11],[13,11,7,14,12,1,3,9,5,0,15,4,8,6,2,10],[6,15,14,9,11,3,0,8,12,2,13,7,1,4,10,5],[10,2,8,4,7,6,1,5,15,11,9,14,3,12,13,0]];
const M=(1n<<64n)-1n, rotr=(x,n)=>((x>>BigInt(n))|(x<<BigInt(64-n)))&M;
function blake2b(input,outLen){
 const h=[...IV]; h[0]^=0x01010000n^BigInt(outLen);
 const data=Buffer.from(input); let offset=0, counter=0n;
 const compress=(block,last)=>{
  const m=[]; for(let i=0;i<16;i++)m.push(block.readBigUInt64LE(i*8));
  const v=[...h,...IV]; v[12]^=counter&M; v[13]^=(counter>>64n)&M; if(last)v[14]=~v[14]&M;
  const G=(a,b,c,d,x,y)=>{v[a]=(v[a]+v[b]+x)&M;v[d]=rotr(v[d]^v[a],32);v[c]=(v[c]+v[d])&M;v[b]=rotr(v[b]^v[c],24);v[a]=(v[a]+v[b]+y)&M;v[d]=rotr(v[d]^v[a],16);v[c]=(v[c]+v[d])&M;v[b]=rotr(v[b]^v[c],63);};
  for(let r=0;r<12;r++){const s=SIGMA[r%10];G(0,4,8,12,m[s[0]],m[s[1]]);G(1,5,9,13,m[s[2]],m[s[3]]);G(2,6,10,14,m[s[4]],m[s[5]]);G(3,7,11,15,m[s[6]],m[s[7]]);G(0,5,10,15,m[s[8]],m[s[9]]);G(1,6,11,12,m[s[10]],m[s[11]]);G(2,7,8,13,m[s[12]],m[s[13]]);G(3,4,9,14,m[s[14]],m[s[15]]);}
  for(let i=0;i<8;i++)h[i]^=v[i]^v[i+8];
 };
 while(data.length-offset>128){counter+=128n;compress(data.subarray(offset,offset+128),false);offset+=128;}
 const rem=data.subarray(offset); const block=Buffer.alloc(128); rem.copy(block); counter+=BigInt(rem.length); compress(block,true);
 const out=Buffer.alloc(64); h.forEach((x,i)=>out.writeBigUInt64LE(x,i*8)); return out.subarray(0,outLen);
}
function ss58Decode(addr){
 if(!addr||typeof addr!=='string'||addr.length<40||addr.length>60)return null;
 let n=0n; for(const c of addr){const i=ALPH.indexOf(c);if(i<0)return null;n=n*58n+BigInt(i);}
 let hex=n.toString(16); if(hex.length%2)hex='0'+hex;
 let bytes=Buffer.from(hex,'hex');
 let lead=0; while(addr[lead]==='1')lead++;
 if(lead)bytes=Buffer.concat([Buffer.alloc(lead),bytes]);
 if(bytes.length!==35||bytes[0]!==42)return null;
 const payload=bytes.subarray(0,33), check=bytes.subarray(33);
 const hash=crypto.createHash('blake2b512').update(Buffer.concat([Buffer.from('SS58PRE'),payload])).digest();
 if(!hash.subarray(0,2).equals(check))return null;
 return payload.subarray(1);
}
const accountKey=pub=>'0x'+ACCOUNT_PREFIX+blake2b(pub,16).toString('hex')+Buffer.from(pub).toString('hex');
const hexBytes=h=>!h||h==='0x'?null:Buffer.from(h.slice(2),'hex');
const u128le=(b,o)=>Number(BigInt('0x'+[...b.subarray(o,o+16)].reverse().map(x=>x.toString(16).padStart(2,'0')).join('')))/1e9;
const u64le=(b,o=0)=>Number(b.readBigUInt64LE(o))/1e9;
async function rpc(method,params){
 const r=await fetch(RPC,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal:AbortSignal.timeout(9000)});
 const d=await r.json(); if(d.error)throw new Error(d.error.message||'RPC error'); return d.result;
}
export async function lookupWallet(cold,hot){
 cold=String(cold||'');hot=String(hot||'');
 const coldPub=ss58Decode(cold), hotPub=hot?ss58Decode(hot):null;
 if(!coldPub||(hot&&!hotPub)){const e=new Error('Invalid SS58 address (Bittensor prefix 42 expected).');e.status=400;throw e;}
 try{
  const [coldAcct,hotAcct,emissionRaw,burnRaw,keys,block]=await Promise.all([
   rpc('state_getStorage',[accountKey(coldPub)]),
   hotPub?rpc('state_getStorage',[accountKey(hotPub)]):null,
   rpc('state_getStorage',[EMISSION_KEY]),
   rpc('state_getStorage',[BURN_KEY]),
   rpc('state_getKeysPaged',['0x'+KEYS_PREFIX,100,'0x'+KEYS_PREFIX]),
   rpc('chain_getHeader',[]),
  ]);
  const bal=raw=>{const b=hexBytes(raw);return b&&b.length>=32?u128le(b,16):0;};
  let uid=null,emission=null;
  if(hotPub&&Array.isArray(keys)){
   const vals=await Promise.all(keys.map(k=>rpc('state_getStorage',[k])));
   vals.forEach((v,i)=>{const b=hexBytes(v);if(b&&b.equals(Buffer.from(hotPub))){const kb=hexBytes(keys[i]);uid=kb[kb.length-2]|(kb[kb.length-1]<<8);}});
   if(uid!=null&&emissionRaw){const b=hexBytes(emissionRaw);const mode=b[0]&3;const o=mode===0?1:2;const len=mode===0?b[0]>>2:(b[0]|(b[1]<<8))>>2;if(uid<len)emission=u64le(b,o+uid*8);}
  }
  const burn=burnRaw?u64le(hexBytes(burnRaw)):null;
  const coldBalance=bal(coldAcct);
  return {ok:true,network:'Bittensor testnet',netuid:NETUID,coldkey:cold,hotkey:hot||null,
   coldBalanceTestTao:coldBalance,hotBalanceTestTao:hotPub?bal(hotAcct):null,
   registered:uid!=null,uid,emissionTestTao:emission,registrationBurnTestTao:burn,
   canAffordRegistration:burn!=null?coldBalance>burn+0.01:null,
   currentBlock:block?parseInt(block.number,16):null,checkedAt:new Date().toISOString(),
   note:'Test TAO has no cash value. Emission is chain allocation, not a cash balance. Registration alone does not mine — a miner agent must run and be scored.'};
 }catch(e){const err=new Error('Testnet RPC unavailable: '+e.message);err.status=502;throw err;}
}
export {blake2b,ss58Decode,accountKey};

export default async function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 try{return res.json(await lookupWallet(req.query.coldkey||'',req.query.hotkey||''));}
 catch(e){return res.status(e.status||502).json({ok:false,error:e.message});}
}
