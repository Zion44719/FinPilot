'use strict';
const readline=require('node:readline/promises');
const {Writable}=require('node:stream');
const {openDatabase,transaction,audit}=require('../backend/database');
const {hashPassword}=require('../backend/auth');
async function main(){
  const db=openDatabase();let muted=false;
  const output=new Writable({write(chunk,encoding,callback){if(!muted)process.stdout.write(chunk);callback();}});
  const rl=readline.createInterface({input:process.stdin,output,terminal:true});
  try{
    const email=(await rl.question('Account email to recover: ')).trim().toLowerCase();
    const user=db.prepare('SELECT id,org_id,name,email FROM users WHERE email=? AND active=1').get(email);
    if(!user)throw Error('Active account not found.');
    const confirmation=await rl.question(`Recover ${user.name} (${user.email})? Type the email again: `);
    if(confirmation.trim().toLowerCase()!==email)throw Error('Recovery cancelled.');
    process.stdout.write('New temporary password (15–128 characters; hidden): ');muted=true;
    const password=await rl.question('');muted=false;process.stdout.write('\nConfirm temporary password (hidden): ');muted=true;
    const repeat=await rl.question('');muted=false;process.stdout.write('\n');if(password!==repeat)throw Error('Passwords do not match.');
    const hash=await hashPassword(password);
    transaction(db,()=>{db.prepare('UPDATE users SET password_hash=?,must_change_password=1 WHERE id=?').run(hash,user.id);db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id);audit(db,user.org_id,null,'auth.operator_recovery',user.id,'Server operator reset a password. All sessions revoked; first-login password change required.');});
    console.log('Temporary password set. Deliver it privately. The user must choose a new password at sign-in.');
  }finally{rl.close();db.close();}
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
