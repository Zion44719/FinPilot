'use strict';
const readline=require('node:readline/promises');
const {Writable}=require('node:stream');
const {openDatabase}=require('../backend/database');
const {bootstrap}=require('../backend/service');
function setupOptions(args){
  const options=Object.create(null),allowed=new Set(['organization','name','email','currency']);
  for(let i=0;i<args.length;i+=2){
    const flag=args[i];
    if(!flag.startsWith('--')||!allowed.has(flag.slice(2))||!args[i+1]||args[i+1].startsWith('--'))throw Error('Supported options: --organization, --name, --email, --currency. Passwords must be entered at the hidden prompt.');
    const key=flag.slice(2);if(options[key])throw Error('Duplicate setup option: '+flag);
    options[key]=args[i+1];
  }
  return options;
}
async function main(){
  const options=setupOptions(process.argv.slice(2));
  const db=openDatabase();
  try{
    if(db.prepare('SELECT 1 FROM organizations').get())throw Error('Workspace already initialized. Manage users from Settings.');
    let muted=false;
    const output=new Writable({write(chunk,encoding,callback){if(!muted)process.stdout.write(chunk);callback();}});
    const rl=readline.createInterface({input:process.stdin,output,terminal:true});
    try{
      const organization=options.organization||await rl.question('Organization name: ');
      const name=options.name||await rl.question('Administrator name: ');
      const email=options.email||await rl.question('Administrator email: ');
      const currency=options.currency||(Object.keys(options).length?'USD':(await rl.question('Accounting currency (optional) [USD]: '))||'USD');
      console.log(`\nOrganization: ${organization}\nAdministrator: ${name}\nSign-in email: ${email}\nAccounting currency: ${currency.toUpperCase()} (fixed after setup)\n`);
      process.stdout.write('Administrator password (15–128 characters; hidden): ');muted=true;
      const password=await rl.question('');muted=false;process.stdout.write('\nConfirm password (hidden): ');muted=true;
      const confirmation=await rl.question('');muted=false;process.stdout.write('\n');
      if(password!==confirmation)throw Error('Passwords do not match.');
      await bootstrap(db,{organization,name,email,currency,password});
      console.log('Workspace created. Run npm start, then sign in. No financial records have been seeded.');
    }finally{rl.close()}
  }finally{db.close()}
}
main().catch(error=>{console.error(error.message);process.exitCode=1});
