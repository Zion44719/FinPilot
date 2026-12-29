'use strict';
const { scrypt, randomBytes, createHash, timingSafeEqual }=require('node:crypto');
const { promisify }=require('node:util');
const derive=promisify(scrypt);
const PASSWORD_OPTIONS={N:131072,r:8,p:1,maxmem:256*1024*1024};
const SESSION_LIFETIME=8*60*60*1000;
const IDLE_LIFETIME=30*60*1000;
const token=()=>randomBytes(32).toString('hex');
const digest=value=>createHash('sha256').update(value).digest('hex');
function validatePassword(password) {
  if(typeof password!=='string'||password.length<15||password.length>128) throw Object.assign(new Error('Use a password between 15 and 128 characters.'),{status:400});
}
async function hashPassword(password) {
  validatePassword(password);
  const salt=randomBytes(16).toString('hex');
  const key=await derive(password,salt,64,PASSWORD_OPTIONS);
  return `scrypt$131072$8$1$${salt}$${key.toString('hex')}`;
}
async function verifyPassword(password, stored) {
  if(typeof password!=='string'||password.length>128)return false;
  const parts=stored.split('$');
  if(parts.length!==6||parts[0]!=='scrypt'||parts[1]!=='131072'||parts[2]!=='8'||parts[3]!=='1')return false;
  const expected=Buffer.from(parts[5],'hex');
  const key=await derive(password,parts[4],64,PASSWORD_OPTIONS);
  return expected.length===key.length&&timingSafeEqual(expected,key);
}
function createSession(db,userId) {
  const raw=token(),csrf=token(),now=Date.now();
  db.prepare('DELETE FROM sessions WHERE expires_at<=? OR last_seen<=?').run(now,now-IDLE_LIFETIME);
  db.prepare('INSERT INTO sessions VALUES(?,?,?,?,?,?)').run(digest(raw),userId,csrf,now,now,now+SESSION_LIFETIME);
  return {token:raw,csrf};
}
function readSession(db,req) {
  const raw=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('finpilot_session='))?.split('=')[1];
  if(!raw||!/^[a-f0-9]{64}$/.test(raw))return null;
  const session=db.prepare(`SELECT s.*,u.org_id,u.email,u.name,u.role,u.department_id,u.must_change_password
    FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND u.active=1`).get(digest(raw));
  if(!session)return null;
  const now=Date.now();
  if(session.expires_at<=now||session.last_seen<=now-IDLE_LIFETIME){db.prepare('DELETE FROM sessions WHERE token_hash=?').run(session.token_hash);return null;}
  db.prepare('UPDATE sessions SET last_seen=? WHERE token_hash=?').run(now,session.token_hash);
  return session;
}
function sessionCookie(raw,secure=false,clear=false) {
  return `finpilot_session=${clear?'':raw}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${clear?0:SESSION_LIFETIME/1000}${secure?'; Secure':''}`;
}
function safeEqual(a,b){if(typeof a!=='string'||typeof b!=='string')return false;const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);}
module.exports={hashPassword,verifyPassword,validatePassword,createSession,readSession,sessionCookie,safeEqual,digest,token};
