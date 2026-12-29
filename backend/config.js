'use strict';
const fs=require('node:fs');
const path=require('node:path');

function runtimeConfig(env=process.env){
  const origin=env.PUBLIC_ORIGIN||env.RENDER_EXTERNAL_URL||'http://localhost:3000';
  const production=env.NODE_ENV==='production';
  const host=env.HOST||(env.RENDER==='true'?'0.0.0.0':'127.0.0.1');
  const port=Number(env.PORT||3000);
  if(!Number.isInteger(port)||port<1||port>65535)throw Error('PORT must be an integer from 1 through 65535.');
  return {origin,production,host,port};
}
function setupProfile(env=process.env){
  const profilePath=path.join(__dirname,'../data/setup-profile.json');
  const local=fs.existsSync(profilePath)?JSON.parse(fs.readFileSync(profilePath,'utf8')):{};
  return {
    organization:env.SETUP_ORGANIZATION||local.organization||'',
    name:env.SETUP_ADMIN_NAME||local.name||'',
    email:env.SETUP_ADMIN_EMAIL||local.email||'',
    currency:env.SETUP_CURRENCY||local.currency||'USD'
  };
}
module.exports={runtimeConfig,setupProfile};
