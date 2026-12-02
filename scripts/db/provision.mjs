import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { requireCondition, requireSafePgOptions, validateHostedTarget, runProvisioning, safeFailure } from './provision-core.mjs';

export async function main(args=process.argv.slice(2),env=process.env) {
  const [mode,...rest]=args;
  requireCondition(['preflight','apply','audit','activate-cron'].includes(mode),'INVALID_MODE');
  requireCondition(env.NODE_TLS_REJECT_UNAUTHORIZED!=='0' && process.env.NODE_TLS_REJECT_UNAUTHORIZED!=='0',
    'TLS_OVERRIDE_FORBIDDEN');
  requireSafePgOptions(env);
  const options={};
  for(let i=0;i<rest.length;i++) {
    const key=rest[i];
    requireCondition(['--target','--project-ref','--resume'].includes(key) && !(key in options),'INVALID_ARGUMENTS');
    if(key==='--resume') options[key]=true;
    else { requireCondition(typeof rest[i+1]==='string' && !rest[i+1].startsWith('--'),'INVALID_ARGUMENTS'); options[key]=rest[++i]; }
  }
  requireCondition(options['--target'] && options['--project-ref'],'EXPLICIT_TARGET_REQUIRED');
  const target=validateHostedTarget(JSON.parse(readFileSync(options['--target'],'utf8')),options['--project-ref']);
  const password=env.IMAHIMA_PROVISION_DB_PASSWORD;
  const apiKey=env.IMAHIMA_PROVISION_API_KEY;
  requireCondition(typeof password==='string' && password.length>=8 && apiKey,'DEDICATED_CREDENTIALS_REQUIRED');
  const ca=readFileSync(target.database.caFile,'utf8');
  requireCondition(ca.includes('BEGIN CERTIFICATE'),'DATABASE_CA_REQUIRED');
  // Exact project origin, no redirects; never inspect or connect .env/CLI-linked DB.
  const response=await fetch(`https://${target.projectRef}.supabase.co/auth/v1/settings`,{
    headers:{apikey:apiKey},redirect:'error',signal:AbortSignal.timeout(15000)});
  requireCondition(response.status===200 && response.headers.get('sb-project-ref')===target.projectRef,'API_PROJECT_REF_MISMATCH');
  requireCondition((await response.json()).disable_signup===true,'SIGNUP_MUST_BE_DISABLED');
  const {caFile,...database}=target.database;
  const client=new pg.Client({...database,password,ssl:{ca,rejectUnauthorized:true,servername:database.host},
    connectionTimeoutMillis:10000,query_timeout:75000,application_name:'imahima-new-project-provision'});
  client.on('error',()=>{}); // pg error objects can contain DSNs/SQL; never log them.
  try {
    await client.connect();
    return await runProvisioning(client,{mode,target,resume:options['--resume']===true,
      onProgress:result=>process.stdout.write(JSON.stringify(result)+'\n')});
  } finally { await client.end().catch(()=>{}); }
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try { process.stdout.write(JSON.stringify(await main())+'\n'); }
  catch(error) { process.stderr.write(JSON.stringify(safeFailure(error))+'\n'); process.exitCode=1; }
}
