'use strict';
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {openDatabase,transaction,audit}=require('./backend/database');
const auth=require('./backend/auth');
const service=require('./backend/service');
const {runtimeConfig,setupProfile}=require('./backend/config');

function createApp({db=openDatabase(),origin=runtimeConfig().origin,production=process.env.NODE_ENV==='production',setupDefaults={},setupKey=process.env.SETUP_TOKEN||'',temporaryStorage=process.env.TEMPORARY_STORAGE==='true'}={}){
  const parsedOrigin=new URL(origin);
  if(parsedOrigin.origin!==origin)throw Error('PUBLIC_ORIGIN must be an origin without a trailing slash or path.');
  if(production&&parsedOrigin.protocol!=='https:')throw Error('Production requires an HTTPS PUBLIC_ORIGIN.');
  if(setupKey&&(typeof setupKey!=='string'||setupKey.length<32||setupKey.length>256))throw Error('SETUP_TOKEN must contain 32–256 characters.');
  const secureCookies=production||parsedOrigin.protocol==='https:';
  const remoteSetupEnabled=!!setupKey&&parsedOrigin.protocol==='https:';
  let credentialJobs=0;
  const setupTokens=new Map();
  const setupLifetime=10*60*1000;
  const loopbackHosts=new Set(['localhost','127.0.0.1','[::1]']);
  const loopbackPeers=new Set(['127.0.0.1','::1','::ffff:127.0.0.1']);
  const initialized=()=>!!db.prepare('SELECT 1 FROM organizations').get();
  const hostMatches=req=>req.headers.host===parsedOrigin.host;
  const localSetupAllowed=req=>!production&&loopbackHosts.has(parsedOrigin.hostname)&&loopbackPeers.has(req.socket.remoteAddress)&&hostMatches(req);
  const setupCookie=(raw,clear=false)=>`finpilot_setup=${clear?'':raw}; Path=/api/setup; HttpOnly; SameSite=Strict; Max-Age=${clear?0:setupLifetime/1000}${secureCookies?'; Secure':''}`;
  const readSetupCookie=req=>(req.headers.cookie||'').split(';').map(part=>part.trim()).find(part=>part.startsWith('finpilot_setup='))?.slice('finpilot_setup='.length);
  const setupEntry=req=>{const raw=readSetupCookie(req);return raw?setupTokens.get(auth.digest(raw)):undefined;};
  const remoteSetupAllowed=req=>remoteSetupEnabled&&hostMatches(req)&&setupEntry(req)?.unlocked===true&&setupEntry(req).expires>Date.now();
  function setupSession(req,res,unlock=false){
    const now=Date.now();for(const [key,value] of setupTokens)if(value.expires<=now)setupTokens.delete(key);
    let raw=readSetupCookie(req),entry=raw&&setupTokens.get(auth.digest(raw));
    if(unlock&&entry){setupTokens.delete(auth.digest(raw));entry=null;}
    if(!entry){
      if(setupTokens.size>=100)service.fail(429,'Too many setup sessions. Retry shortly.');
      raw=auth.token();entry={csrf:auth.token(),expires:now+setupLifetime,unlocked:unlock};setupTokens.set(auth.digest(raw),entry);
    }
    res.setHeader('Set-Cookie',setupCookie(raw));
    const defaults={organization:typeof setupDefaults.organization==='string'?setupDefaults.organization:'',name:typeof setupDefaults.name==='string'?setupDefaults.name:'',email:typeof setupDefaults.email==='string'?setupDefaults.email:'',currency:typeof setupDefaults.currency==='string'?setupDefaults.currency:'USD'};
    return {required:true,available:true,csrf:entry.csrf,defaults};
  }
  async function credentialWork(fn){if(credentialJobs>=2)service.fail(429,'Authentication is busy. Please retry shortly.');credentialJobs++;try{return await fn()}finally{credentialJobs--}}
  const json=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data));};
  function rateLimit(key,limit){
    const now=Date.now(),windowMs=15*60*1000;
    db.prepare('DELETE FROM login_attempts WHERE window_start<?').run(now-windowMs);
    const row=db.prepare('SELECT * FROM login_attempts WHERE key=?').get(key);
    if(row&&row.count>=limit)service.fail(429,'Too many attempts. Please retry in 15 minutes.');
    if(row)db.prepare('UPDATE login_attempts SET count=count+1 WHERE key=?').run(key);
    else db.prepare('INSERT INTO login_attempts VALUES(?,1,?)').run(key,now);
  }
  async function body(req){
    if(!(req.headers['content-type']||'').startsWith('application/json'))service.fail(415,'Use application/json.');
    let size=0;const parts=[];
    for await(const part of req){size+=part.length;if(size>32768)service.fail(413,'Request body is too large.');parts.push(part);}
    try{const data=JSON.parse(Buffer.concat(parts).toString('utf8'));if(!data||typeof data!=='object'||Array.isArray(data))throw Error();return data}catch{service.fail(400,'Invalid JSON object.');}
  }
  const server=http.createServer(async(req,res)=>{
    const requestId=randomUUID();let session;
    res.setHeader('X-Request-ID',requestId);res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    if(production)res.setHeader('Strict-Transport-Security','max-age=31536000');
    let pathname;
    try{pathname=new URL(req.url,'http://localhost').pathname;}catch{return json(res,400,{error:'Invalid request URL.',requestId});}
    res.once('finish',()=>{
      if(pathname.startsWith('/api/')&&session){try{audit(db,session.org_id,session.user_id,'api.request',requestId,`${req.method} ${pathname} · HTTP ${res.statusCode}`)}catch{console.error('Request audit write failed',requestId);}}
    });
    try{
      if(pathname==='/api/health'&&req.method==='GET'){
        try{db.prepare('SELECT 1 FROM organizations LIMIT 1').get();return json(res,200,{ok:true});}catch{return json(res,503,{ok:false});}
      }
      if(pathname==='/api/public-config'&&req.method==='GET')return json(res,200,{temporaryStorage});
      if(!pathname.startsWith('/api/')){
        if(!['GET','HEAD'].includes(req.method))service.fail(405,'Method not allowed.');
        const files={'/':'index.html','/index.html':'index.html','/app.js':'app.js','/client.js':'client.js','/style.css':'style.css','/ui-additions.css':'ui-additions.css'};
        if(!files[pathname])service.fail(404,'Not found.');
        const file=files[pathname],types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8'};
        res.setHeader('Content-Type',types[path.extname(file)]);return res.end(req.method==='HEAD'?'':fs.readFileSync(path.join(__dirname,file)));
      }
      if(!['GET','POST','PATCH'].includes(req.method))service.fail(405,'Method not allowed.');
      if(req.method!=='GET'&&req.headers.origin!==origin)service.fail(403,'Request origin is not allowed.');
      const inputBody=req.method!=='GET'?await body(req):null;
      if(pathname==='/api/setup'&&req.method==='GET'){
        if(initialized())return json(res,200,{required:false,available:false});
        if(!localSetupAllowed(req)&&!remoteSetupAllowed(req))return json(res,200,{required:true,available:false,...(remoteSetupEnabled&&hostMatches(req)?{unlockRequired:true}:{})});
        rateLimit('setup-get:'+auth.digest(req.socket.remoteAddress),60);
        return json(res,200,setupSession(req,res));
      }
      if(pathname==='/api/setup/unlock'&&req.method==='POST'){
        if(initialized())service.fail(409,'This workspace is already configured. Sign in to continue.');
        if(!remoteSetupEnabled||!hostMatches(req))service.fail(403,'Online setup is not enabled for this origin.');
        rateLimit('setup-unlock:'+auth.digest(req.socket.remoteAddress),8);
        if(!auth.safeEqual(inputBody.token,setupKey))service.fail(403,'The setup key is incorrect. Check the private value in your hosting dashboard.');
        return json(res,200,setupSession(req,res,true));
      }
      if(pathname==='/api/setup'&&req.method==='POST'){
        if(initialized())service.fail(409,'This workspace is already configured. Sign in or ask an administrator for access.');
        if(!localSetupAllowed(req)&&!remoteSetupAllowed(req))service.fail(403,'Unlock online setup before creating this workspace.');
        rateLimit('setup-post:'+auth.digest(req.socket.remoteAddress),8);
        const raw=readSetupCookie(req),entry=raw&&setupTokens.get(auth.digest(raw));
        if(!entry||entry.expires<=Date.now()||!auth.safeEqual(req.headers['x-setup-token'],entry.csrf))service.fail(403,'Your setup session has expired or is invalid. Refresh the setup page and retry.');
        if(inputBody.password!==inputBody.confirm_password)service.fail(400,'The passwords do not match.');
        if(inputBody.confirmed!==true)service.fail(400,'Confirm the organization and accounting currency before creating the workspace.');
        await credentialWork(()=>service.bootstrap(db,{organization:inputBody.organization,name:inputBody.name,email:inputBody.email,currency:inputBody.currency||'USD',password:inputBody.password}));
        setupTokens.clear();res.setHeader('Set-Cookie',setupCookie('',true));
        return json(res,201,{ok:true});
      }
      if(pathname==='/api/auth/login'&&req.method==='POST'){
        const input=inputBody,address=service.email(input.email);
        rateLimit('login-ip:'+auth.digest(req.socket.remoteAddress||'unknown'),40);
        const accountKey='login-account:'+auth.digest(address);rateLimit(accountKey,8);
        const user=db.prepare('SELECT * FROM users WHERE email=?').get(address);
        const dummy='scrypt$131072$8$1$00000000000000000000000000000000$'+'00'.repeat(64);
        const valid=await credentialWork(()=>auth.verifyPassword(input.password,user?.password_hash||dummy));
        if(!user||!user.active||!valid){if(user)audit(db,user.org_id,null,'auth.login_failed',null,'Unsuccessful sign-in.');service.fail(401,'Email or password is incorrect.');}
        const currentUser=db.prepare('SELECT * FROM users WHERE id=? AND active=1').get(user.id);
        if(!currentUser||currentUser.password_hash!==user.password_hash)service.fail(401,'Email or password is incorrect.');
        const result=transaction(db,()=>{
          const old=auth.readSession(db,req);if(old)db.prepare('DELETE FROM sessions WHERE token_hash=?').run(old.token_hash);
          db.prepare('DELETE FROM login_attempts WHERE key=?').run(accountKey);
          const value=auth.createSession(db,user.id);audit(db,user.org_id,user.id,'auth.login',user.id,'Session established.');return value;
        });
        res.setHeader('Set-Cookie',auth.sessionCookie(result.token,secureCookies));
        return json(res,200,{csrf:result.csrf,must_change_password:!!currentUser.must_change_password});
      }
      session=auth.readSession(db,req);if(!session)service.fail(401,'Sign in to continue.');
      rateLimit('api:'+session.user_id,600);
      if(req.method!=='GET'&&!auth.safeEqual(req.headers['x-csrf-token'],session.csrf_token))service.fail(403,'Invalid CSRF token. Refresh and retry.');
      if(pathname==='/api/auth/session'&&req.method==='GET')return json(res,200,{csrf:session.csrf_token,user:{id:session.user_id,name:session.name,email:session.email,role:session.role,must_change_password:!!session.must_change_password}});
      if(pathname==='/api/auth/logout'&&req.method==='POST'){
        transaction(db,()=>{db.prepare('DELETE FROM sessions WHERE token_hash=?').run(session.token_hash);audit(db,session.org_id,session.user_id,'auth.logout',session.user_id,'Session revoked.');});
        res.setHeader('Set-Cookie',auth.sessionCookie('',secureCookies,true));return json(res,200,{ok:true});
      }
      if(pathname==='/api/auth/password'&&req.method==='POST'){
        const input=inputBody;rateLimit('password:'+session.user_id,8);
        const user=db.prepare('SELECT * FROM users WHERE id=? AND active=1').get(session.user_id);
        const result=await credentialWork(async()=>{
          if(!await auth.verifyPassword(input.current_password,user.password_hash))service.fail(401,'Current password is incorrect.');
          if(input.current_password===input.new_password)service.fail(400,'Choose a different password.');
          return auth.hashPassword(input.new_password);
        });
        transaction(db,()=>{
          const current=db.prepare('SELECT * FROM users WHERE id=? AND active=1').get(user.id);
          if(!current||current.password_hash!==user.password_hash)service.fail(409,'Account changed. Sign in again.');
          if(!db.prepare('SELECT 1 FROM sessions WHERE token_hash=?').get(session.token_hash))service.fail(401,'Session revoked. Sign in again.');
          db.prepare('UPDATE users SET password_hash=?,must_change_password=0 WHERE id=?').run(result,user.id);
          db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id);
          audit(db,user.org_id,user.id,'auth.password_changed',user.id,'Password changed; all sessions revoked.');
        });
        res.setHeader('Set-Cookie',auth.sessionCookie('',secureCookies,true));return json(res,200,{ok:true});
      }
      if(session.must_change_password)service.fail(403,'Change your temporary password before accessing records.');
      const url=new URL(req.url,origin);
      if(pathname==='/api/workspace'&&req.method==='GET')return json(res,200,service.workspace(db,session,url.searchParams.get('month')||new Date().toISOString().slice(0,7)));
      if(pathname==='/api/exports/records'&&req.method==='GET'){
        const selectedMonth=url.searchParams.get('month')||new Date().toISOString().slice(0,7),view=service.workspace(db,session,selectedMonth);
        const selected=view.records.filter(r=>r.record_date.startsWith(selectedMonth));
        const rows=[['Reference','Kind','Counterparty','Department','Date','Currency','Amount','Status','Source reference','Requester'],...selected.map(r=>[r.reference,r.kind,r.vendor,r.department_name,r.record_date,view.organization.currency,(r.amount_cents/100).toFixed(2),r.status,r.source_reference,r.requester])];
        const csv=rows.map(row=>row.map(value=>'"'+String(value).replace(/^[=+@\-\t\r]/,"'$&").replaceAll('"','""')+'"').join(',')).join('\r\n');
        audit(db,session.org_id,session.user_id,'records.exported',null,`${selectedMonth} · ${selected.length} records · Permission-scoped CSV`);
        return json(res,200,{csv,month:selectedMonth});
      }
      if(pathname==='/api/expenses'&&req.method==='POST')return json(res,201,service.createRecord(db,session,inputBody,'expense'));
      if(pathname==='/api/journals'&&req.method==='POST')return json(res,201,service.createRecord(db,session,inputBody,'journal'));
      const decision=pathname.match(/^\/api\/records\/([a-f0-9-]{36})\/decision$/);
      if(decision&&req.method==='POST')return json(res,200,service.decideRecord(db,session,decision[1],inputBody));
      const detail=pathname.match(/^\/api\/records\/([a-f0-9-]{36})$/);
      if(detail&&req.method==='GET'){
        const record=service.records(db,session).find(r=>r.id===detail[1]);if(!record)service.fail(404,'Record not found.');
        const lines=db.prepare('SELECT l.account,l.debit_cents,l.credit_cents FROM journal_lines l JOIN journals j ON j.id=l.journal_id WHERE j.org_id=? AND j.record_id=?').all(session.org_id,record.id);
        return json(res,200,{record,lines});
      }
      if(pathname==='/api/departments'&&req.method==='POST'){
        service.requireRole(session,service.MANAGE);const input=inputBody,name=service.text(input.name,'department name',80),budget=service.cents(input.monthly_budget_cents??0,true),id=randomUUID();
        transaction(db,()=>{if(db.prepare('SELECT 1 FROM departments WHERE org_id=? AND name=?').get(session.org_id,name))service.fail(409,'Department already exists.');db.prepare('INSERT INTO departments VALUES(?,?,?,?)').run(id,session.org_id,name,budget);audit(db,session.org_id,session.user_id,'department.created',id,`${name} · Monthly budget ${budget} currency cents`);});return json(res,201,{id});
      }
      const dept=pathname.match(/^\/api\/departments\/([a-f0-9-]{36})$/);
      if(dept&&req.method==='PATCH'){
        service.requireRole(session,service.MANAGE);const d=service.department(db,session,dept[1]),input=inputBody,budget=service.cents(input.monthly_budget_cents,true);
        transaction(db,()=>{db.prepare('UPDATE departments SET monthly_budget_cents=? WHERE id=? AND org_id=?').run(budget,d.id,session.org_id);audit(db,session.org_id,session.user_id,'department.budget_changed',d.id,`${d.name} · ${d.monthly_budget_cents} → ${budget} currency cents per month; current planning budget, not versioned.`);});return json(res,200,{ok:true});
      }
      if(pathname==='/api/policy'&&req.method==='PATCH'){
        service.requireRole(session,['admin']);const input=inputBody,limit=service.cents(input.manager_limit_cents,true);
        transaction(db,()=>{db.prepare('UPDATE organizations SET manager_limit_cents=? WHERE id=?').run(limit,session.org_id);audit(db,session.org_id,session.user_id,'approval.policy_changed',session.org_id,`Department manager limit: ${limit} currency cents. Self-approval remains prohibited.`);});return json(res,200,{ok:true});
      }
      if(pathname==='/api/users'&&req.method==='GET'){
        service.requireRole(session,['admin']);return json(res,200,{users:db.prepare('SELECT u.id,u.name,u.email,u.role,u.department_id,u.active,u.must_change_password,d.name department_name FROM users u LEFT JOIN departments d ON d.id=u.department_id WHERE u.org_id=? ORDER BY u.name').all(session.org_id)});
      }
      if(pathname==='/api/users'&&req.method==='POST'){const input=inputBody;return json(res,201,await credentialWork(()=>service.createUser(db,session,input)));}
      const userMatch=pathname.match(/^\/api\/users\/([a-f0-9-]{36})$/);
      if(userMatch&&req.method==='PATCH'){
        service.requireRole(session,['admin']);const input=inputBody,target=db.prepare('SELECT * FROM users WHERE id=? AND org_id=?').get(userMatch[1],session.org_id);
        if(!target)service.fail(404,'User not found.');if(target.id===session.user_id)service.fail(403,'You cannot change your own access. Ask another administrator.');
        if(!service.ROLES.includes(input.role)||typeof input.active!=='boolean')service.fail(400,'Provide a valid role and active flag.');
        const departmentId=input.department_id||null;if(departmentId)service.department(db,session,departmentId);
        if(['employee','department_manager'].includes(input.role)&&!departmentId)service.fail(400,'This role requires a department.');
        transaction(db,()=>{db.prepare('UPDATE users SET role=?,department_id=?,active=? WHERE id=?').run(input.role,departmentId,input.active?1:0,target.id);db.prepare('DELETE FROM sessions WHERE user_id=?').run(target.id);audit(db,session.org_id,session.user_id,'user.access_changed',target.id,`${target.email} · ${input.role} · ${input.active?'active':'disabled'} · Sessions revoked.`);});return json(res,200,{ok:true});
      }
      if(pathname==='/api/audit'&&req.method==='GET'){
        service.requireRole(session,service.FINANCE);return json(res,200,{events:db.prepare('SELECT a.*,u.name actor_name FROM audit_events a LEFT JOIN users u ON u.id=a.actor_id WHERE a.org_id=? ORDER BY a.id DESC LIMIT 500').all(session.org_id)});
      }
      service.fail(404,'Endpoint not found.');
    }catch(error){
      if(res.headersSent)return res.end();
      const status=error.status||500;if(status===500)console.error('Server error',requestId,error.code||error.name);
      if(status===429)res.setHeader('Retry-After','900');
      json(res,status,{error:status===500?'The request could not be completed. Contact your administrator with the request ID.':error.message,requestId});
    }
  });
  server.requestTimeout=15000;server.headersTimeout=10000;server.keepAliveTimeout=5000;
  return {server,db};
}
if(require.main===module){
  const config=runtimeConfig();
  const {server,db}=createApp({origin:config.origin,production:config.production,setupDefaults:setupProfile()});
  server.listen(config.port,config.host,()=>console.log('FinPilot listening at '+config.origin));
  for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>server.close(()=>{db.close();process.exit(0)}));
}
module.exports={createApp};
