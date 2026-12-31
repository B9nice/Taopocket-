import test from 'node:test';
import assert from 'node:assert/strict';
import handler, { ss58Decode, ss58Encode, accountKey } from '../api/deployer.js';

const OWNER='5CRvXCyHsoDaeay4p7QG9cjTLfUBSJUqcrJJbNyhPqki5hVB';
async function call(method,query={}){let status,body;const res={setHeader(){},status(c){status=c;return this},json(b){body=b;return this}};await handler({method,query,headers:{}},res);return{status,body};}

test('SS58 decode/encode round-trip and account storage key matches known owner key',()=>{
  const pub=ss58Decode(OWNER); assert.equal(pub.length,32);
  assert.equal(ss58Encode(pub),OWNER);
  assert.equal(accountKey(pub),'0x26aa394eea5630e07c48ae0c9558cef7b99d880ec681799c0cf30e8886371da9dd1414d8387e9cf79935cb9458edb279102ec92d89a142ede81c1c91f2da7826e911a457c4a5bf38e7ff072b5544db54');
  assert.equal(ss58Decode('notanaddress'),null);
  assert.equal(ss58Decode(OWNER.slice(0,-1)+'1'),null);
});
test('POST registration is refused: user signs, no custody',async()=>{
  const {status,body}=await call('POST'); assert.equal(status,405); assert.match(body.error,/holds no keys/);
});
test('invalid coldkey rejected, seed-phrase style input never accepted',async()=>{
  const {status}=await call('GET',{coldkey:'word '.repeat(12).trim()}); assert.equal(status,400);
});
