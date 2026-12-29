'use strict';
const {DatabaseSync,backup}=require('node:sqlite');
const fs=require('node:fs');
const path=require('node:path');
async function main(){
  const source=path.resolve(process.env.DATABASE_PATH||path.join(__dirname,'../data/finpilot.sqlite'));
  if(!fs.existsSync(source))throw Error('Database not found. Initialize the workspace first.');
  const destination=path.join(path.dirname(source),'backups','finpilot-'+new Date().toISOString().replaceAll(':','-')+'.sqlite');
  fs.mkdirSync(path.dirname(destination),{recursive:true,mode:0o700});
  if(fs.existsSync(destination))throw Error('Backup destination already exists.');
  const db=new DatabaseSync(source,{readOnly:true});
  try{await backup(db,destination);fs.chmodSync(destination,0o600);console.log('Consistent SQLite backup created: '+destination);}finally{db.close();}
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
