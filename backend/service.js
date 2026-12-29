'use strict';
const {randomUUID}=require('node:crypto');
const {transaction,audit}=require('./database');
const {hashPassword,validatePassword}=require('./auth');
const FINANCE=['admin','finance_manager','accountant','viewer'];
const MANAGE=['admin','finance_manager'];
const ROLES=['admin','finance_manager','accountant','department_manager','employee','viewer'];
function fail(status,message){throw Object.assign(new Error(message),{status});}
function text(value,label,max=120,optional=false){if(typeof value!=='string'||(!optional&&!value.trim())||value.length>max||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value))fail(400,`Invalid ${label}.`);return value.trim();}
function cents(value,allowZero=false){if(!Number.isSafeInteger(value)||value<(allowZero?0:1)||value>1000000000)fail(400,'Amount must be integer currency cents within the supported limit.');return value;}
function validDate(value){if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,10)!==value||value<'2000-01-01'||value>'2100-12-31')fail(400,'Enter a valid date from 2000 through 2100.');return value;}
function email(value){const result=text(value,'email',254).toLowerCase();if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result))fail(400,'Enter a valid email.');return result;}
function requireRole(user,roles){if(!roles.includes(user.role))fail(403,'Your role does not permit this action.');}
function department(db,user,id){const d=db.prepare('SELECT * FROM departments WHERE id=? AND org_id=?').get(id,user.org_id);if(!d)fail(404,'Department not found.');if(!FINANCE.includes(user.role)&&id!==user.department_id)fail(403,'This department is outside your access.');return d;}
function scope(user,alias='r') {return FINANCE.includes(user.role)?{sql:`${alias}.org_id=?`,args:[user.org_id]}:user.role==='department_manager'?{sql:`${alias}.org_id=? AND ${alias}.department_id=?`,args:[user.org_id,user.department_id]}:{sql:`${alias}.org_id=? AND ${alias}.created_by=?`,args:[user.org_id,user.user_id]};}
function canApprove(user,record,org){return record.status==='Pending'&&record.created_by!==user.user_id&&(MANAGE.includes(user.role)||(user.role==='department_manager'&&record.kind==='expense'&&record.department_id===user.department_id&&record.amount_cents<=org.manager_limit_cents));}
function records(db,user){const s=scope(user);const org=db.prepare('SELECT * FROM organizations WHERE id=?').get(user.org_id);return db.prepare(`SELECT r.*,d.name AS department_name,u.name AS requester,v.name AS reviewer FROM records r JOIN departments d ON d.id=r.department_id JOIN users u ON u.id=r.created_by LEFT JOIN users v ON v.id=r.decided_by WHERE ${s.sql} ORDER BY r.created_at DESC,r.id DESC`).all(...s.args).map(r=>({...r,can_approve:canApprove(user,r,org)}));}
function createRecord(db,user,input,kind){
  requireRole(user,kind==='journal'?['admin','finance_manager','accountant']:ROLES.filter(r=>r!=='viewer'));
  const dept=department(db,user,text(input.department_id,'department ID'));
  const vendor=text(input.vendor,'counterparty'),category=text(input.category,'category',80),reference=text(input.reference,'reference',80),source=text(input.source_reference,'source reference',240),description=text(input.description||'','description',1000,true),recordDate=validDate(input.record_date),amount=cents(input.amount_cents);
  const direction=kind==='expense'?'expense':input.direction;if(!['expense','income'].includes(direction))fail(400,'Invalid journal direction.');
  const id=randomUUID();
  return transaction(db,()=>{
    if(db.prepare('SELECT 1 FROM records WHERE org_id=? AND reference=? COLLATE NOCASE').get(user.org_id,reference))fail(409,'This reference already exists. Duplicate submission prevented.');
    db.prepare(`INSERT INTO records(id,org_id,kind,direction,department_id,vendor,category,reference,source_reference,description,record_date,amount_cents,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,user.org_id,kind,direction,dept.id,vendor,category,reference,source,description,recordDate,amount,user.user_id,new Date().toISOString());
    audit(db,user.org_id,user.user_id,'record.submitted',id,`${kind} · ${reference} · ${amount} currency cents · department ${dept.name}`);
    return {id};
  });
}
function decideRecord(db,user,id,input){
  if(!['approve','reject'].includes(input.decision)||input.reviewed!==true)fail(400,'Confirm review and choose approve or reject.');
  const note=text(input.note,'review note',1000);
  return transaction(db,()=>{
    const r=db.prepare('SELECT * FROM records WHERE id=? AND org_id=?').get(id,user.org_id);if(!r)fail(404,'Record not found.');
    const org=db.prepare('SELECT * FROM organizations WHERE id=?').get(user.org_id);
    if(r.status!=='Pending')fail(409,'This request has already been decided.');
    if(r.created_by===user.user_id)fail(403,'You cannot approve or reject your own request.');
    if(!canApprove(user,r,org))fail(403,'This request is outside your approval role, department, or amount limit.');
    const now=new Date().toISOString(),approved=input.decision==='approve';
    if(approved){
      const journalId=randomUUID();
      const debit=r.direction==='income'?'cash':'expense';
      const credit=r.direction==='income'?'revenue':r.kind==='expense'?'accounts_payable':'cash';
      db.prepare('INSERT INTO journals(id,org_id,record_id,posted_at) VALUES(?,?,?,?)').run(journalId,user.org_id,r.id,now);
      const insert=db.prepare('INSERT INTO journal_lines(journal_id,account,debit_cents,credit_cents) VALUES(?,?,?,?)');
      insert.run(journalId,debit,r.amount_cents,0);insert.run(journalId,credit,0,r.amount_cents);
      const balance=db.prepare('SELECT SUM(debit_cents) debit,SUM(credit_cents) credit FROM journal_lines WHERE journal_id=?').get(journalId);
      if(balance.debit!==balance.credit||balance.debit!==r.amount_cents)fail(409,'Journal validation failed. No records were posted.');
    }
    db.prepare('UPDATE records SET status=?,decided_by=?,decided_at=?,decision_note=? WHERE id=? AND status=\'Pending\'').run(approved?'Approved':'Rejected',user.user_id,now,note,r.id);
    audit(db,user.org_id,user.user_id,approved?'record.approved':'record.rejected',r.id,`${r.reference} · ${note}${approved?' · Balanced journal posted; no payment initiated.':''}`);
    return {id:r.id,status:approved?'Approved':'Rejected'};
  });
}
function workspace(db,user,month){
  if(typeof month!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))fail(400,'Use a valid YYYY-MM reporting month.');
  const organization=db.prepare('SELECT * FROM organizations WHERE id=?').get(user.org_id);
  const all=records(db,user),visible=all.filter(r=>r.record_date.startsWith(month));
  const departments=db.prepare(`SELECT * FROM departments WHERE org_id=? ${FINANCE.includes(user.role)?'':'AND id=?'} ORDER BY name`).all(...(FINANCE.includes(user.role)?[user.org_id]:[user.org_id,user.department_id]));
  const s=scope(user);
  const lines=db.prepare(`SELECT l.*,r.record_date FROM journal_lines l JOIN journals j ON j.id=l.journal_id JOIN records r ON r.id=j.record_id WHERE ${s.sql}`).all(...s.args);
  const monthLines=lines.filter(l=>l.record_date.startsWith(month));
  const balance=(items,account)=>items.filter(l=>l.account===account).reduce((a,l)=>a+l.debit_cents-l.credit_cents,0);
  const revenue=-balance(monthLines,'revenue'),expenses=balance(monthLines,'expense');
  const stats={revenue,expenses,profit:revenue-expenses,cash:balance(lines.filter(l=>l.record_date.slice(0,7)<=month),'cash'),payable:-balance(lines.filter(l=>l.record_date.slice(0,7)<=month),'accounts_payable')};
  const departmentSummary=departments.map(d=>({...d,approved_cents:visible.filter(r=>r.department_id===d.id&&r.direction==='expense'&&r.status==='Approved').reduce((n,r)=>n+r.amount_cents,0),pending_cents:visible.filter(r=>r.department_id===d.id&&r.direction==='expense'&&r.status==='Pending').reduce((n,r)=>n+r.amount_cents,0)}));
  return {user:{id:user.user_id,name:user.name,email:user.email,role:user.role,department_id:user.department_id,must_change_password:!!user.must_change_password},organization,departments,records:all,stats,departmentSummary,month,scope:FINANCE.includes(user.role)?'Organization':user.role==='department_manager'?'Your department':'Your submitted records'};
}
async function createUser(db,actor,input){
  requireRole(actor,['admin']);
  const name=text(input.name,'name',100),address=email(input.email),role=input.role;
  if(!ROLES.includes(role))fail(400,'Invalid user role.');
  let departmentId=input.department_id||null;
  if(departmentId)department(db,actor,departmentId);
  if(['employee','department_manager'].includes(role)&&!departmentId)fail(400,'This role requires a department.');
  validatePassword(input.password);
  const passwordHash=await hashPassword(input.password),id=randomUUID();
  return transaction(db,()=>{
    const currentActor=db.prepare('SELECT role FROM users WHERE id=? AND org_id=? AND active=1').get(actor.user_id,actor.org_id);
    if(!currentActor||currentActor.role!=='admin')fail(403,'Administrator access has changed. Sign in again.');
    if(actor.token_hash&&!db.prepare('SELECT 1 FROM sessions WHERE token_hash=?').get(actor.token_hash))fail(403,'Session revoked. Sign in again.');
    if(db.prepare('SELECT 1 FROM users WHERE email=?').get(address))fail(409,'This email is unavailable.');
    db.prepare('INSERT INTO users(id,org_id,email,name,password_hash,role,department_id,must_change_password,created_at) VALUES(?,?,?,?,?,?,?,1,?)').run(id,actor.org_id,address,name,passwordHash,role,departmentId,new Date().toISOString());
    audit(db,actor.org_id,actor.user_id,'user.created',id,`${address} · ${role} · Password change required at first sign-in.`);
    return {id};
  });
}
async function bootstrap(db,input){
  if(db.prepare('SELECT 1 FROM organizations').get())fail(409,'An organization already exists. Use the administrator user-management screen.');
  const name=text(input.organization,'organization',100),userName=text(input.name,'name',100),address=email(input.email),currency=text(input.currency||'USD','currency',3).toUpperCase();
  if(!Intl.supportedValuesOf('currency').includes(currency))fail(400,'Unsupported accounting currency.');
  if(new Intl.NumberFormat('en',{style:'currency',currency}).resolvedOptions().maximumFractionDigits!==2)fail(400,'This version supports accounting currencies with two decimal places only.');
  const passwordHash=await hashPassword(input.password),orgId=randomUUID(),userId=randomUUID();
  return transaction(db,()=>{
    if(db.prepare('SELECT 1 FROM organizations').get())fail(409,'Workspace already initialized.');
    db.prepare('INSERT INTO organizations(id,name,currency) VALUES(?,?,?)').run(orgId,name,currency);
    db.prepare('INSERT INTO users(id,org_id,email,name,password_hash,role,created_at) VALUES(?,?,?,?,?,?,?)').run(userId,orgId,address,userName,passwordHash,'admin',new Date().toISOString());
    for(const name of ['Finance','Engineering','Operations','Sales & Marketing'])db.prepare('INSERT INTO departments(id,org_id,name) VALUES(?,?,?)').run(randomUUID(),orgId,name);
    audit(db,orgId,userId,'workspace.created',orgId,'Organization initialized with no financial records.');
    return {orgId,userId};
  });
}
module.exports={FINANCE,MANAGE,ROLES,fail,text,cents,email,requireRole,department,scope,records,createRecord,decideRecord,workspace,createUser,bootstrap};
