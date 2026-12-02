import { readFileSync,existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { createDeviceVerifierPool } from '../../server/device-verifier.ts';
import { requireCondition,requireSafePgOptions,safeFailure } from './provision-core.mjs';
import { validateNativeTarget,validateSecrets,generateSecrets,loginPairs,nativePreflight,
  createNativeLogins,auditNativeLogins,verifyLoginConnections } from './native-logins-core.mjs';
import { validateCa,writePrivateJson,buildLoginUrl,runtimeValues,validateRuntimeEnvironment } from './native-login-settings.mjs';

export async function poolSession(url) {
  const pool=createDeviceVerifierPool(url);
  try {
    const client=await pool.connect();
    client.on('error',()=>{});
    return {client,close:async()=>{client.release();await pool.end();}};
  } catch(error) { await pool.end().catch(()=>{});throw error; }
}

export async function main(args=process.argv.slice(2),env=process.env) {
  let phase='arguments';
  try {
    const [mode,...flags]=args;
    requireCondition(['generate','preflight','create','audit','verify','export-runtime','verify-runtime'].includes(mode),'NATIVE_INVALID_MODE');
    const options={};
    for(let i=0;i<flags.length;i+=2) {
      requireCondition(['--target','--project-ref','--secrets','--receipt','--output'].includes(flags[i]) &&
        !(flags[i] in options) && flags[i+1] && !flags[i+1].startsWith('--'),'NATIVE_INVALID_ARGUMENTS');
      options[flags[i]]=flags[i+1];
    }
    const secretFile=options['--secrets'] ?? '.runtime/native-login-secrets.json';
    if(mode==='generate') {
      writePrivateJson(secretFile,generateSecrets());
      return {status:'generated',mode};
    }
    requireCondition(env.NODE_TLS_REJECT_UNAUTHORIZED!=='0' && process.env.NODE_TLS_REJECT_UNAUTHORIZED!=='0','NATIVE_TLS_OVERRIDE_FORBIDDEN');
    requireSafePgOptions(env);
    if(mode==='verify-runtime') {
      phase='runtime-settings';
      validateRuntimeEnvironment(env);
      phase='runtime-login-tls';
      return await verifyLoginConnections({connectLogin:pair=>poolSession(
        env[pair===loginPairs[0]?'DEVICE_VERIFIER_DATABASE_URL':'DEVICE_RECOVERY_DATABASE_URL'])});
    }
    phase='target';
    requireCondition(options['--target'] && options['--project-ref'],'NATIVE_EXPLICIT_TARGET_REQUIRED');
    const target=validateNativeTarget(JSON.parse(readFileSync(options['--target'],'utf8')),options['--project-ref']);
    const ca=validateCa(readFileSync(target.database.caFile,'utf8'));
    const secrets=['create','verify','export-runtime'].includes(mode)
      ? validateSecrets(JSON.parse(readFileSync(secretFile,'utf8'))) : undefined;
    if(mode==='export-runtime') {
      requireCondition(options['--output'],'NATIVE_OUTPUT_REQUIRED');
      writePrivateJson(options['--output'],runtimeValues(target,secrets));
      return {status:'exported',mode,projectRef:target.projectRef};
    }
    const receiptFile=options['--receipt'] ?? '.runtime/native-login-receipt.json';
    phase='credentials';
    requireCondition(typeof env.IMAHIMA_PROVISION_DB_PASSWORD==='string' && env.IMAHIMA_PROVISION_DB_PASSWORD.length>=8 &&
      env.IMAHIMA_PROVISION_API_KEY,'DEDICATED_CREDENTIALS_REQUIRED');
    phase='api-identity';
    const response=await fetch(`https://${target.projectRef}.supabase.co/auth/v1/settings`,{
      headers:{apikey:env.IMAHIMA_PROVISION_API_KEY},redirect:'error',signal:AbortSignal.timeout(15000)});
    requireCondition(response.status===200 && response.headers.get('sb-project-ref')===target.projectRef,'API_PROJECT_REF_MISMATCH');
    requireCondition((await response.json()).disable_signup===true,'SIGNUP_MUST_BE_DISABLED');
    const {caFile,...database}=target.database;
    const admin=new pg.Client({...database,password:env.IMAHIMA_PROVISION_DB_PASSWORD,
      ssl:{ca,rejectUnauthorized:true,servername:database.host},connectionTimeoutMillis:10000,query_timeout:60000,
      application_name:'imahima-native-login-setup'});
    admin.on('error',()=>{});
    try {
      phase='admin-tls-connect';
      await admin.connect();
      phase=mode;
      if(mode==='preflight') {
        const result=await nativePreflight(admin,target);
        return {...result,receipt:undefined}; // baseline retained only by create
      }
      if(mode==='create') return await createNativeLogins(admin,{target,secrets,saveReceipt:async receipt=>{
        if(existsSync(receiptFile)) {
          requireCondition(JSON.stringify(JSON.parse(readFileSync(receiptFile,'utf8')))===JSON.stringify(receipt),
            'NATIVE_EXISTING_RECEIPT_DIFFERS');
        } else writePrivateJson(receiptFile,receipt);
      }});
      const receipt=JSON.parse(readFileSync(receiptFile,'utf8'));
      const report=await auditNativeLogins(admin,{target,receipt});
      if(mode==='audit') return report;
      phase='login-tls-and-permissions';
      const connectionReport=await verifyLoginConnections({connectLogin:pair=>poolSession(buildLoginUrl(target,pair,secrets[pair.passwordKey]))});
      // Catch grants/DDL changed during the connection verification as well.
      await auditNativeLogins(admin,{target,receipt});
      return {...connectionReport,projectRef:target.projectRef,existingCatalog:'unchanged',bootstrapCheckpoint:'unchanged'};
    } finally { await admin.end().catch(()=>{}); }
  } catch(error) {
    // Do not retain raw errors/causes/SQL/URLs in anything printed by the CLI.
    const report={...safeFailure(error),phase};
    const sanitized=new Error(report.code);
    sanitized.safeReport=report;
    throw sanitized;
  }
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try { process.stdout.write(JSON.stringify(await main())+'\n'); }
  catch(error) { process.stderr.write(JSON.stringify(error.safeReport ?? safeFailure(error))+'\n');process.exitCode=1; }
}
