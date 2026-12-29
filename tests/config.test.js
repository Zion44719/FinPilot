'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {runtimeConfig}=require('../backend/config');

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
