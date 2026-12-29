'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {runtimeConfig}=require('../backend/config');
const {openDatabase}=require('../backend/database');
const {createApp}=require('../server');
const {once}=require('node:events');

test('local runtime defaults remain private and deterministic',()=>{
  assert.deepEqual(runtimeConfig({}),{origin:'http://localhost:3000',production:false,host:'127.0.0.1',port:3000});
});
test('Render runtime binds its public port and uses the documented HTTPS URL',()=>{
  assert.deepEqual(runtimeConfig({RENDER:'true',RENDER_EXTERNAL_URL:'https://finpilot-test.onrender.com',NODE_ENV:'production',PORT:'10000'}),{origin:'https://finpilot-test.onrender.com',production:true,host:'0.0.0.0',port:10000});
});
test('explicit origin and listener settings override hosting defaults',()=>{
  const config=runtimeConfig({PUBLIC_ORIGIN:'https://finance.example.test',RENDER_EXTERNAL_URL:'https://automatic.onrender.com',HOST:'127.0.0.1',PORT:'8080'});
  assert.equal(config.origin,'https://finance.example.test');assert.equal(config.host,'127.0.0.1');assert.equal(config.port,8080);
  for(const value of ['0','-1','65536','abc'])assert.throws(()=>runtimeConfig({PORT:value}),/PORT/);
});
test('free preview reports temporary storage without exposing private setup settings',async t=>{
  const db=openDatabase(':memory:');
  const {server}=createApp({db,origin:'http://localhost:3000',production:false,setupKey:'Synthetic-private-key-for-config-tests-only',temporaryStorage:true,setupDefaults:{email:'private@example.test'}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));db.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const response=await fetch(base+'/api/public-config');assert.equal(response.status,200);assert.deepEqual(await response.json(),{temporaryStorage:true});
  assert.equal((await fetch(base+'/api/workspace')).status,401);
});
