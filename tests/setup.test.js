'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const http=require('node:http');
const {openDatabase}=require('../backend/database');
const {createApp}=require('../server');
const ORIGIN='http://localhost:3000';
const PASSWORD='First-run setup test passphrase!';

async function fixture(t,options={}){
  const db=openDatabase(':memory:');
  const {server}=createApp({db,origin:ORIGIN,production:false,setupKey:'',...options});server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));db.close();});
  const base='http://127.0.0.1:'+server.address().port;
  async function request(route,{method='GET',data,cookie,token,origin=ORIGIN,host='localhost:3000'}={}){
    return new Promise((resolve,reject)=>{
      const req=http.request(base+route,{method,headers:{Host:host,...(method!=='GET'?{Origin:origin}:{}),...(data?{'Content-Type':'application/json'}:{}),...(cookie?{Cookie:cookie}:{}),...(token?{'X-Setup-Token':token}:{})}},res=>{
        const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>{try{const headers={get:name=>{const value=res.headers[name.toLowerCase()];return Array.isArray(value)?value[0]:value||null;}};resolve({status:res.statusCode,body:JSON.parse(Buffer.concat(chunks).toString()),headers});}catch(error){reject(error);}});
      });
      req.on('error',reject);req.end(data?JSON.stringify(data):undefined);
    });
  }
  const getSetup=async()=>{const r=await request('/api/setup');return {...r,cookie:r.headers.get('set-cookie')?.split(';')[0],token:r.body.csrf};};
  return {db,request,getSetup};
}
const input=overrides=>({organization:'Zionhilt Test',name:'Test Administrator',email:'setup@example.test',password:PASSWORD,confirm_password:PASSWORD,confirmed:true,...overrides});

test('local first-run setup returns protected defaults without creating any accounts',async t=>{
  const {db,getSetup}=await fixture(t,{setupDefaults:{organization:'Zionhilt Test',email:'setup@example.test',password:'must never be exposed'}});
  const response=await getSetup();assert.equal(response.status,200);assert.equal(response.body.required,true);assert.equal(response.body.available,true);
  assert.equal(response.body.defaults.organization,'Zionhilt Test');assert.equal(response.body.defaults.email,'setup@example.test');assert.equal(response.body.defaults.password,undefined);
  assert.match(response.token,/^[a-f0-9]{64}$/);assert.match(response.headers.get('set-cookie'),/HttpOnly; SameSite=Strict/);assert.match(response.headers.get('set-cookie'),/Path=\/api\/setup/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n,0);
});
test('setup requires same-origin request, valid host, and a live cookie-bound CSRF token',async t=>{
  const {db,request,getSetup}=await fixture(t),session=await getSetup();
  assert.equal((await request('/api/setup',{method:'POST',data:input()})).status,403);
  assert.equal((await request('/api/setup',{method:'POST',data:input(),cookie:session.cookie,token:'invalid'})).status,403);
  assert.equal((await request('/api/setup',{method:'POST',data:input(),token:session.token})).status,403);
  assert.equal((await request('/api/setup',{method:'POST',data:input(),cookie:session.cookie,token:session.token,origin:'https://outside.example'})).status,403);
  assert.equal((await request('/api/setup',{method:'POST',data:input(),cookie:session.cookie,token:session.token,host:'outside.example'})).status,403);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM organizations').get().n,0);
});
test('validation failures preserve an empty database and usable setup form',async t=>{
  const {db,request,getSetup}=await fixture(t),session=await getSetup();
  for(const override of [{confirm_password:'does not match'},{confirmed:false},{organization:''},{email:'invalid'},{password:'short',confirm_password:'short'},{currency:'JPY'}]){
    const response=await request('/api/setup',{method:'POST',data:input(override),cookie:session.cookie,token:session.token});assert.equal(response.status,400,JSON.stringify(response.body));
  }
  assert.equal(db.prepare('SELECT COUNT(*) n FROM organizations').get().n,0);assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n,0);
  assert.equal((await getSetup()).body.required,true);
});
test('in-app setup creates an administrator and default departments, then permanently closes',async t=>{
  const {db,request,getSetup}=await fixture(t),session=await getSetup();
  const created=await request('/api/setup',{method:'POST',data:input(),cookie:session.cookie,token:session.token});assert.equal(created.status,201);
  const org=db.prepare('SELECT * FROM organizations').get();assert.equal(org.name,'Zionhilt Test');assert.equal(org.currency,'USD');
  const admin=db.prepare('SELECT * FROM users').get();assert.equal(admin.role,'admin');assert.equal(admin.email,'setup@example.test');assert.match(admin.password_hash,/^scrypt\$/);
  assert.equal(JSON.stringify(created.body).includes(PASSWORD),false);assert.equal(db.prepare('SELECT COUNT(*) n FROM departments').get().n,4);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM records').get().n,0);assert.equal(db.prepare('SELECT COUNT(*) n FROM sessions').get().n,0);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM audit_events WHERE action='workspace.created'").get().n,1);
  const status=await getSetup();assert.deepEqual(status.body,{required:false,available:false});assert.equal(status.headers.get('set-cookie'),null);
  assert.equal((await request('/api/setup',{method:'POST',data:input({email:'attacker@example.test'}),cookie:session.cookie,token:session.token})).status,409);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n,1);
  const login=await request('/api/auth/login',{method:'POST',data:{email:'setup@example.test',password:PASSWORD}});assert.equal(login.status,200);assert.match(login.headers.get('set-cookie'),/finpilot_session=/);
});
test('simultaneous setup attempts commit only one organization and administrator',async t=>{
  const {db,request,getSetup}=await fixture(t),session=await getSetup();
  const create=()=>request('/api/setup',{method:'POST',data:input({currency:'NGN'}),cookie:session.cookie,token:session.token});
  const results=await Promise.all([create(),create()]);assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM organizations').get().n,1);assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n,1);assert.equal(db.prepare('SELECT currency FROM organizations').get().currency,'NGN');
});
test('setup is disabled for production and non-local configured origins',async t=>{
  for(const options of [{production:true,origin:'https://finance.example.test'},{origin:'http://finance.example.test'}]){
    const {db,request}=await fixture(t,options);
    const status=await request('/api/setup');assert.deepEqual(status.body,{required:true,available:false});assert.equal(status.headers.get('set-cookie'),null);
    const result=await request('/api/setup',{method:'POST',origin:options.origin,data:input()});assert.equal(result.status,403);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM organizations').get().n,0);
  }
});
test('failed organization initialization rolls back all setup data and can be retried',async t=>{
  const {db,request,getSetup}=await fixture(t),session=await getSetup();
  db.exec("CREATE TRIGGER fail_setup BEFORE INSERT ON departments BEGIN SELECT RAISE(ABORT,'Injected setup failure'); END");
  const failed=await request('/api/setup',{method:'POST',cookie:session.cookie,token:session.token,data:input()});assert.equal(failed.status,500);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM organizations').get().n,0);assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n,0);assert.equal(db.prepare('SELECT COUNT(*) n FROM audit_events').get().n,0);
  db.exec('DROP TRIGGER fail_setup');
  assert.equal((await request('/api/setup',{method:'POST',cookie:session.cookie,token:session.token,data:input()})).status,201);
});

test('hosted setup hides defaults until the private key unlocks an HTTPS cookie session',async t=>{
  const origin='https://finpilot.example.test',host='finpilot.example.test',key='Synthetic-setup-key-for-integration-tests-only';
  const {db,request}=await fixture(t,{production:true,origin,setupKey:key,setupDefaults:{organization:'Zionhilt Test',email:'private@example.test'}});
  const locked=await request('/api/setup',{host});assert.deepEqual(locked.body,{required:true,available:false,unlockRequired:true});assert.equal(locked.headers.get('set-cookie'),null);
  const wrong=await request('/api/setup/unlock',{method:'POST',host,origin,data:{token:'wrong'}});assert.equal(wrong.status,403);assert.equal(JSON.stringify(wrong.body).includes(key),false);
  const unlocked=await request('/api/setup/unlock',{method:'POST',host,origin,data:{token:key}});assert.equal(unlocked.status,200);assert.equal(unlocked.body.defaults.email,'private@example.test');assert.equal(JSON.stringify(unlocked.body).includes(key),false);assert.match(unlocked.headers.get('set-cookie'),/; Secure/);
  const cookie=unlocked.headers.get('set-cookie').split(';')[0];
  const restored=await request('/api/setup',{host,cookie});assert.equal(restored.body.available,true);
  const without=await request('/api/setup',{method:'POST',host,origin,data:input(),token:unlocked.body.csrf});assert.equal(without.status,403);
  const created=await request('/api/setup',{method:'POST',host,origin,cookie,token:unlocked.body.csrf,data:input()});assert.equal(created.status,201);assert.match(created.headers.get('set-cookie'),/Max-Age=0; Secure/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n,1);
  assert.deepEqual((await request('/api/setup',{host})).body,{required:false,available:false});
  assert.equal((await request('/api/setup/unlock',{method:'POST',host,origin,data:{token:key}})).status,409);
});
test('hosted setup rejects non-HTTPS origins, wrong hosts, cross-origin unlocks and short keys',async t=>{
  const key='Synthetic-setup-key-for-integration-tests-only';
  const insecure=await fixture(t,{origin:'http://finpilot.example.test',setupKey:key});
  assert.deepEqual((await insecure.request('/api/setup',{host:'finpilot.example.test'})).body,{required:true,available:false});
  const {db,request}=await fixture(t,{production:true,origin:'https://finpilot.example.test',setupKey:key});
  assert.equal((await request('/api/setup/unlock',{method:'POST',host:'attacker.example.test',origin:'https://finpilot.example.test',data:{token:key}})).status,403);
  assert.equal((await request('/api/setup/unlock',{method:'POST',host:'finpilot.example.test',origin:'https://attacker.example.test',data:{token:key}})).status,403);
  assert.throws(()=>createApp({db,origin:'https://finpilot.example.test',production:true,setupKey:'too-short'}),/SETUP_TOKEN/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM organizations').get().n,0);
});
