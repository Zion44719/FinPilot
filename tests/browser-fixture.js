'use strict';
// Explicit, isolated UI test server. Never opens the application's persistent database.
const {openDatabase}=require('../backend/database');
const {bootstrap,createUser}=require('../backend/service');
const {createApp}=require('../server');
async function main(){
  if(process.env.NODE_ENV==='production')throw Error('The UI test fixture cannot run in production.');
  const db=openDatabase(':memory:');
  const {orgId,userId}=await bootstrap(db,{organization:'FinPilot QA · Temporary',name:'QA Administrator',email:'admin@qa.test',currency:'USD',password:'FinPilot QA-only passphrase!'});
  const departmentId=db.prepare('SELECT id FROM departments WHERE org_id=? ORDER BY name').get(orgId).id;
  const result=await createUser(db,{user_id:userId,org_id:orgId,role:'admin'},{name:'QA Reviewer',email:'reviewer@qa.test',password:'FinPilot QA-only passphrase!',role:'finance_manager',department_id:departmentId});
  db.prepare('UPDATE users SET must_change_password=0 WHERE id=?').run(result.id);
  const {server}=createApp({db,origin:'http://localhost:3001'});
  server.listen(3001,'127.0.0.1',()=>console.log('Isolated UI test fixture: http://localhost:3001 (in-memory synthetic accounts only)'));
  for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>server.close(()=>{db.close();process.exit(0)}));
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
