'use strict';
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {once}=require('node:events');
const {mkdtempSync,rmSync}=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {openDatabase}=require('../backend/database');
const {bootstrap}=require('../backend/service');
const {verifyPassword,sessionCookie}=require('../backend/auth');
const {createApp}=require('../server');
const {backup}=require('node:sqlite');

const PASSWORD='FinPilot test passphrase 2048!';
const ORIGIN='http://localhost:3000';
const actors={},sessions={};let db,server,base,orgId,deptA,deptB,foreignDept,foreignRecord;

async function request(route,{method='GET',data,session,origin=ORIGIN,csrf=true}={}){
  const response=await fetch(base+route,{method,headers:{...(method!=='GET'?{Origin:origin}:{}),...(data?{'Content-Type':'application/json'}:{}),...(session?{Cookie:session.cookie,...(csrf?{'X-CSRF-Token':session.csrf}:{})}:{})},body:data?JSON.stringify(data):undefined});
  const contentType=response.headers.get('content-type')||'';
  const body=contentType.includes('application/json')?await response.json():await response.text();
  return {status:response.status,body,headers:response.headers};
}
async function login(key){const result=await request('/api/auth/login',{method:'POST',data:{email:actors[key].email,password:PASSWORD}});assert.equal(result.status,200,JSON.stringify(result.body));return {cookie:result.headers.get('set-cookie').split(';')[0],csrf:result.body.csrf};}
function expense(reference,overrides={}){return {vendor:'Test supplier',category:'Office & equipment',department_id:deptA,reference,source_reference:'Receipt '+reference,description:'A documented business expense',record_date:'2026-12-26',amount_cents:12550,...overrides};}
async function submit(reference,actor='employee',overrides={}){const result=await request('/api/expenses',{method:'POST',session:sessions[actor],data:expense(reference,overrides)});assert.equal(result.status,201,JSON.stringify(result.body));return result.body.id;}
async function decide(id,actor='finance',decision='approve',overrides={}){return request('/api/records/'+id+'/decision',{method:'POST',session:sessions[actor],data:{decision,reviewed:true,note:'Checked supporting receipt and departmental allocation.',...overrides}});}

before(async()=>{
  db=openDatabase(':memory:');
  ({orgId}=await bootstrap(db,{organization:'Test organization',name:'Test Admin',email:'admin@example.test',password:PASSWORD,currency:'USD'}));
  const admin=db.prepare('SELECT * FROM users WHERE role=\'admin\'').get();actors.admin=admin;
  const departments=db.prepare('SELECT * FROM departments WHERE org_id=? ORDER BY name').all(orgId);deptA=departments[0].id;deptB=departments[1].id;
  for(const [key,role,dept] of [['finance','finance_manager',null],['accountant','accountant',null],['manager','department_manager',deptA],['employee','employee',deptA],['otherEmployee','employee',deptB],['viewer','viewer',null],['temporary','employee',deptA],['throttle','employee',deptA]]){
    const user={id:randomUUID(),org_id:orgId,email:key.toLowerCase()+'@example.test',name:key,role,department_id:dept};
    db.prepare('INSERT INTO users(id,org_id,email,name,password_hash,role,department_id,must_change_password,created_at) VALUES(?,?,?,?,?,?,?,?,?)').run(user.id,orgId,user.email,key,admin.password_hash,role,dept,key==='temporary'?1:0,new Date().toISOString());actors[key]=user;
  }
  const secondOrg=randomUUID();foreignDept=randomUUID();
  db.prepare('INSERT INTO organizations(id,name,currency) VALUES(?,?,?)').run(secondOrg,'Other tenant','NGN');
  db.prepare('INSERT INTO departments(id,org_id,name) VALUES(?,?,?)').run(foreignDept,secondOrg,'Private department');
  const other={id:randomUUID(),org_id:secondOrg,email:'foreign@example.test',role:'admin',name:'Foreign Admin'};actors.foreign=other;
  db.prepare('INSERT INTO users(id,org_id,email,name,password_hash,role,created_at) VALUES(?,?,?,?,?,?,?)').run(other.id,secondOrg,other.email,other.name,admin.password_hash,'admin',new Date().toISOString());
  foreignRecord=randomUUID();db.prepare(`INSERT INTO records(id,org_id,kind,direction,department_id,vendor,category,reference,source_reference,description,record_date,amount_cents,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(foreignRecord,secondOrg,'expense','expense',foreignDept,'Private vendor','Private','PRIVATE-001','PRIVATE-SOURCE','','2026-12-26',999,other.id,new Date().toISOString());
  ({server}=createApp({db,origin:ORIGIN,production:false,setupKey:''}));server.listen(0,'127.0.0.1');await once(server,'listening');base='http://127.0.0.1:'+server.address().port;
  for(const key of ['admin','finance','accountant','manager','employee','otherEmployee','viewer','temporary','foreign'])sessions[key]=await login(key);
});
after(async()=>{if(server){await new Promise(resolve=>server.close(resolve));}db?.close();});

test('unauthenticated records are blocked and database files are never served',async()=>{
  assert.equal((await request('/api/workspace')).status,401);
  assert.equal((await request('/data/finpilot.sqlite')).status,404);
  assert.equal((await request('/backend/database.js')).status,404);
  const page=await request('/');assert.equal(page.status,200);assert.match(page.headers.get('content-security-policy'),/script-src 'self'/);
  assert.equal(page.headers.get('x-frame-options'),'DENY');assert.equal(page.headers.get('cache-control'),'no-store');
});
test('passwords are salted scrypt hashes; cookies are HttpOnly and production cookies Secure',async()=>{
  const user=db.prepare('SELECT * FROM users WHERE id=?').get(actors.admin.id);
  assert.match(user.password_hash,/^scrypt\$131072\$8\$1\$/);assert.equal(user.password_hash.includes(PASSWORD),false);
  assert.equal(await verifyPassword(PASSWORD,user.password_hash),true);assert.equal(await verifyPassword('Incorrect password',user.password_hash),false);
  const response=await request('/api/auth/login',{method:'POST',data:{email:actors.admin.email,password:PASSWORD}});
  assert.match(response.headers.get('set-cookie'),/HttpOnly/);assert.match(response.headers.get('set-cookie'),/SameSite=Strict/);
  assert.match(sessionCookie('test',true),/; Secure/);
  const raw=response.headers.get('set-cookie').split(';')[0].split('=')[1];assert.equal(db.prepare('SELECT 1 FROM sessions WHERE token_hash=?').get(raw),undefined);
  assert.throws(()=>createApp({db,production:true,origin:ORIGIN}),/HTTPS/);
});
test('CSRF and origin checks are enforced on write endpoints',async()=>{
  const data=expense('CSRF-001');
  assert.equal((await request('/api/expenses',{method:'POST',data,session:sessions.employee,csrf:false})).status,403);
  assert.equal((await request('/api/expenses',{method:'POST',data,session:sessions.employee,origin:'https://evil.example'})).status,403);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM records WHERE reference=?').get('CSRF-001').n,0);
});
test('exports enforce visibility, escape spreadsheet formulas, and record export events',async()=>{
  const id=await submit('EXPORT-SAFE','employee',{vendor:'=HYPERLINK("https://invalid.test")'});
  const response=await request('/api/exports/records?month=2026-12',{session:sessions.employee});
  assert.equal(response.status,200);assert.match(response.body.csv,/"'=HYPERLINK/);
  assert.equal(response.body.csv.includes('PRIVATE-001'),false);
  assert.ok(db.prepare("SELECT 1 FROM audit_events WHERE actor_id=? AND action='records.exported'").get(actors.employee.id));
  assert.ok(id);
});
test('organization and department scopes apply to reads, details, and submissions',async()=>{
  const mine=await submit('SCOPE-A'),other=await submit('SCOPE-B','otherEmployee',{department_id:deptB});
  const employee=await request('/api/workspace?month=2026-12',{session:sessions.employee});
  assert.ok(employee.body.records.some(r=>r.id===mine));assert.ok(!employee.body.records.some(r=>r.id===other));assert.ok(!employee.body.records.some(r=>r.id===foreignRecord));
  assert.equal(employee.body.departments.length,1);assert.equal(employee.body.departments[0].id,deptA);
  assert.equal((await request('/api/records/'+other,{session:sessions.employee})).status,404);
  assert.equal((await request('/api/records/'+foreignRecord,{session:sessions.admin})).status,404);
  assert.equal((await request('/api/expenses',{method:'POST',session:sessions.employee,data:expense('WRONG-DEPARTMENT',{department_id:deptB})})).status,403);
  assert.equal((await request('/api/expenses',{method:'POST',session:sessions.admin,data:expense('WRONG-ORG',{department_id:foreignDept})})).status,404);
  assert.equal((await decide(foreignRecord,'admin')).status,404);
  const foreign=await request('/api/workspace?month=2026-12',{session:sessions.foreign});assert.equal(foreign.body.organization.currency,'NGN');assert.equal(foreign.body.records.length,1);
});
test('viewer cannot submit; employees and managers cannot submit cash journals or administer users',async()=>{
  assert.equal((await request('/api/expenses',{method:'POST',session:sessions.viewer,data:expense('VIEWER-WRITE')})).status,403);
  assert.equal((await request('/api/journals',{method:'POST',session:sessions.manager,data:expense('MGR-JOURNAL',{direction:'income'})})).status,403);
  assert.equal((await request('/api/users',{session:sessions.employee})).status,403);
  assert.equal((await request('/api/audit',{session:sessions.employee})).status,403);
  assert.equal((await request('/api/policy',{method:'PATCH',session:sessions.finance,data:{manager_limit_cents:100}})).status,403);
});
test('self-approval is prohibited including administrators; departmental limits apply',async()=>{
  const self=await submit('ADMIN-SELF','admin');assert.equal((await decide(self,'admin')).status,403);
  const own=await submit('EMPLOYEE-SELF');assert.equal((await decide(own,'employee')).status,403);
  const managerOwn=await submit('MANAGER-SELF','manager');assert.equal((await decide(managerOwn,'manager')).status,403);
  const other=await submit('MANAGER-CROSS-DEPT','otherEmployee',{department_id:deptB});assert.equal((await decide(other,'manager')).status,403);
  const large=await submit('MANAGER-LIMIT','employee',{amount_cents:500001});assert.equal((await decide(large,'manager')).status,403);
  assert.equal((await decide(large,'finance')).status,200);
  const small=await submit('MANAGER-ALLOWED');assert.equal((await decide(small,'manager')).status,200);
});
test('review confirmation and note are required; duplicate decision posts exactly once',async()=>{
  const id=await submit('POST-ONCE');
  assert.equal((await decide(id,'finance','approve',{reviewed:false})).status,400);
  assert.equal((await decide(id,'finance','approve',{note:''})).status,400);
  const results=await Promise.all([decide(id),decide(id)]);assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  const journal=db.prepare('SELECT * FROM journals WHERE record_id=?').get(id);assert.ok(journal);
  const lines=db.prepare('SELECT * FROM journal_lines WHERE journal_id=?').all(journal.id);
  assert.equal(lines.length,2);assert.equal(lines.reduce((n,l)=>n+l.debit_cents,0),12550);assert.equal(lines.reduce((n,l)=>n+l.credit_cents,0),12550);
  assert.deepEqual(lines.map(l=>l.account).sort(),['accounts_payable','expense']);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM journals WHERE record_id=?').get(id).n,1);
});
test('duplicate references and invalid financial input are rejected on the server',async()=>{
  await submit('UNIQUE-REF');
  assert.equal((await request('/api/expenses',{method:'POST',session:sessions.employee,data:expense('unique-ref')})).status,409);
  for(const amount of [0,-1,1.5,'1200',1000000001])assert.equal((await request('/api/expenses',{method:'POST',session:sessions.employee,data:expense('INVALID-'+amount,{amount_cents:amount})})).status,400);
  assert.equal((await request('/api/expenses',{method:'POST',session:sessions.employee,data:expense('BAD-DATE',{record_date:'2026-02-30'})})).status,400);
  assert.equal((await request('/api/expenses',{method:'POST',session:sessions.employee,data:expense('NO-SOURCE',{source_reference:''})})).status,400);
  assert.equal((await request('/api/workspace?month=2026-13',{session:sessions.admin})).status,400);
});
test('failed posting rolls back journal, status, and financial audit atomically',async()=>{
  const id=await submit('ROLLBACK');
  db.exec("CREATE TRIGGER test_failure BEFORE INSERT ON journal_lines WHEN NEW.credit_cents>0 BEGIN SELECT RAISE(ABORT,'Injected test failure'); END");
  try{assert.equal((await decide(id)).status,500);}finally{db.exec('DROP TRIGGER test_failure');}
  assert.equal(db.prepare('SELECT status FROM records WHERE id=?').get(id).status,'Pending');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM journals WHERE record_id=?').get(id).n,0);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM audit_events WHERE target_id=? AND action='record.approved'").get(id).n,0);
});
test('rejected requests never affect the ledger and submitted records/audit events are immutable',async()=>{
  const id=await submit('REJECTED');assert.equal((await decide(id,'finance','reject')).status,200);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM journals WHERE record_id=?').get(id).n,0);
  assert.throws(()=>db.prepare('UPDATE records SET amount_cents=1 WHERE id=?').run(id),/immutable/);
  assert.throws(()=>db.prepare('DELETE FROM records WHERE id=?').run(id),/cannot be deleted/);
  assert.throws(()=>db.exec('UPDATE audit_events SET detail=\'changed\''),/append only/);
  assert.throws(()=>db.exec('DELETE FROM audit_events'),/append only/);
});
test('department budgets and accrual/cash reports derive from approved balanced journals',async()=>{
  const before=(await request('/api/workspace?month=2026-12',{session:sessions.admin})).body.stats;
  const id=await submit('REPORT-ACCRUAL');await decide(id);
  let after=(await request('/api/workspace?month=2026-12',{session:sessions.admin})).body.stats;
  assert.equal(after.expenses-before.expenses,12550);assert.equal(after.payable-before.payable,12550);assert.equal(after.cash,before.cash);
  const journal=await request('/api/journals',{method:'POST',session:sessions.accountant,data:expense('REPORT-INCOME',{direction:'income',amount_cents:200000})});assert.equal(journal.status,201);await decide(journal.body.id);
  const final=(await request('/api/workspace?month=2026-12',{session:sessions.admin})).body.stats;
  assert.equal(final.revenue-after.revenue,200000);assert.equal(final.cash-after.cash,200000);
  const cashExpense=await request('/api/journals',{method:'POST',session:sessions.accountant,data:expense('REPORT-CASH-EXPENSE',{direction:'expense',amount_cents:8000})});
  assert.equal(cashExpense.status,201);await decide(cashExpense.body.id);
  const cashFinal=(await request('/api/workspace?month=2026-12',{session:sessions.admin})).body.stats;
  assert.equal(cashFinal.cash,final.cash-8000);assert.equal(cashFinal.expenses,final.expenses+8000);assert.equal(cashFinal.payable,final.payable);
  assert.equal((await request('/api/departments/'+deptA,{method:'PATCH',session:sessions.finance,data:{monthly_budget_cents:100000}})).status,200);
  const view=(await request('/api/workspace?month=2026-12',{session:sessions.admin})).body;
  const dept=view.departmentSummary.find(d=>d.id===deptA);assert.equal(dept.monthly_budget_cents,100000);assert.ok(dept.approved_cents>0);
});
test('temporary passwords require rotation, and changing a password revokes all sessions',async()=>{
  assert.equal((await request('/api/workspace',{session:sessions.temporary})).status,403);
  assert.equal((await request('/api/auth/password',{method:'POST',session:sessions.temporary,data:{current_password:PASSWORD,new_password:'short'}})).status,400);
  const response=await request('/api/auth/password',{method:'POST',session:sessions.temporary,data:{current_password:PASSWORD,new_password:'A different strong test passphrase!'}});assert.equal(response.status,200);
  assert.equal((await request('/api/auth/session',{session:sessions.temporary})).status,401);
  assert.equal(db.prepare('SELECT must_change_password FROM users WHERE id=?').get(actors.temporary.id).must_change_password,0);
});
test('admin creates users without exposing hashes; access changes revoke sessions',async()=>{
  const created=await request('/api/users',{method:'POST',session:sessions.admin,data:{name:'New Employee',email:'new@example.test',password:PASSWORD,role:'employee',department_id:deptA}});assert.equal(created.status,201);
  assert.equal(db.prepare('SELECT must_change_password FROM users WHERE id=?').get(created.body.id).must_change_password,1);
  const listed=await request('/api/users',{session:sessions.admin});assert.equal(JSON.stringify(listed.body).includes('password_hash'),false);assert.equal(JSON.stringify(listed.body).includes(PASSWORD),false);
  const changed=await request('/api/users/'+actors.otherEmployee.id,{method:'PATCH',session:sessions.admin,data:{role:'employee',department_id:deptB,active:false}});assert.equal(changed.status,200);
  assert.equal((await request('/api/workspace',{session:sessions.otherEmployee})).status,401);
  assert.equal((await request('/api/users/'+actors.admin.id,{method:'PATCH',session:sessions.admin,data:{role:'viewer',active:false}})).status,403);
});
test('expired and logged-out sessions cannot read financial records',async()=>{
  const session=await login('viewer');
  assert.equal((await request('/api/auth/logout',{method:'POST',session,data:{}})).status,200);
  assert.equal((await request('/api/workspace',{session})).status,401);
  const expired=await login('viewer');db.prepare('UPDATE sessions SET last_seen=? WHERE user_id=?').run(Date.now()-31*60*1000,actors.viewer.id);
  assert.equal((await request('/api/workspace',{session:expired})).status,401);
});
test('repeated failed logins are rate limited without exposing account existence',async()=>{
  for(let i=0;i<8;i++){const result=await request('/api/auth/login',{method:'POST',data:{email:actors.throttle.email,password:'wrong'}});assert.equal(result.status,401);assert.equal(result.body.error,'Email or password is incorrect.');}
  assert.equal((await request('/api/auth/login',{method:'POST',data:{email:actors.throttle.email,password:PASSWORD}})).status,429);
});
test('SQLite records and consistent WAL-inclusive backups survive reopening',async()=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'finpilot-test-')),file=path.join(dir,'db.sqlite');let persistent;
  try{
    persistent=openDatabase(file);persistent.prepare('INSERT INTO organizations(id,name,currency) VALUES(?,?,?)').run('persisted','Persisted organization','USD');
    const destination=path.join(dir,'backup.sqlite');await backup(persistent,destination);
    persistent.close();persistent=openDatabase(destination);assert.equal(persistent.prepare('SELECT name FROM organizations WHERE id=?').get('persisted').name,'Persisted organization');
    persistent.close();persistent=openDatabase(file);assert.equal(persistent.prepare('SELECT name FROM organizations WHERE id=?').get('persisted').name,'Persisted organization');
  }
  finally{persistent?.close();rmSync(dir,{recursive:true,force:true});}
});
test('setup rejects ambiguous currency precision and cannot create a second organization',async()=>{
  const clean=openDatabase(':memory:');
  try{await assert.rejects(bootstrap(clean,{organization:'Precision test',name:'Admin',email:'currency@example.test',password:PASSWORD,currency:'JPY'}),/two decimal/);assert.equal(clean.prepare('SELECT COUNT(*) n FROM organizations').get().n,0);}
  finally{clean.close();}
  await assert.rejects(bootstrap(db,{organization:'Duplicate',name:'Admin',email:'duplicate@example.test',password:PASSWORD,currency:'USD'}),/already exists/);
});
