import { X509Certificate } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { readFileSync,writeFileSync,openSync,closeSync,unlinkSync,fsyncSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireCondition,safeFailure } from './provision-core.mjs';
import { loginPairs,productionRef,validateSecrets } from './native-logins-core.mjs';

export const runtimeCaPath='/tmp/imahima-supabase-db-ca.crt';

export function validateCa(pem) {
  const pattern=/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g;
  const certificates=pem.match(pattern);
  requireCondition(certificates?.length>0 && pem.replace(pattern,'').trim()==='' &&
    certificates.every(cert=>new X509Certificate(cert).ca), 'NATIVE_INVALID_CA');
  return pem;
}

// Create empty -> restrict access -> write secrets. Do not expose content in
// stdout, error messages, process arguments or an inheritable Windows ACL.
export function writePrivateJson(filename,value) {
  const file=resolve(filename);
  const fd=openSync(file,'wx',0o600);
  try {
    if(process.platform==='win32') {
      const output=execFileSync('whoami',['/user','/fo','csv','/nh'],{encoding:'utf8',windowsHide:true});
      const sid=output.match(/S-1-5-(?:\d+-)*\d+/)?.[0];
      requireCondition(sid,'NATIVE_WINDOWS_OWNER_SID');
      execFileSync('icacls',[file,'/inheritance:r','/grant:r',`*${sid}:(F)`],{windowsHide:true,stdio:'pipe'});
    }
    writeFileSync(fd,JSON.stringify(value,null,2)+'\n');
    fsyncSync(fd);
  } catch(error) { closeSync(fd); unlinkSync(file); throw error; }
  closeSync(fd);
}

export function buildLoginUrl(target,pair,password,caFile=target.database.caFile) {
  const url=new URL(`postgresql://${target.database.host}:5432/postgres`);
  url.username=`${pair.login}.${target.projectRef}`;
  url.password=password;
  url.searchParams.set('sslmode','verify-full');
  url.searchParams.set('sslrootcert',caFile===runtimeCaPath?runtimeCaPath:resolve(caFile));
  return url.href;
}

export function runtimeValues(target,secrets) {
  validateSecrets(secrets);
  const ca=validateCa(readFileSync(target.database.caFile,'utf8'));
  return {
    DEVICE_VERIFIER_DATABASE_URL:buildLoginUrl(target,loginPairs[0],secrets.devicePassword,runtimeCaPath),
    DEVICE_RECOVERY_DATABASE_URL:buildLoginUrl(target,loginPairs[1],secrets.recoveryPassword,runtimeCaPath),
    DEVICE_RECOVERY_CHALLENGE_SECRET:secrets.challengeSecret,
    SUPABASE_DB_CA_BASE64:Buffer.from(ca).toString('base64'),
  };
}

export function validateRuntimeEnvironment(env,readCa=readFileSync) {
  requireCondition(env.NODE_TLS_REJECT_UNAUTHORIZED!=='0','NATIVE_TLS_OVERRIDE_FORBIDDEN');
  requireCondition(env.SUPABASE_URL===`https://${productionRef}.supabase.co`,'NATIVE_RUNTIME_PROJECT_MISMATCH');
  requireCondition(/^[a-f0-9]{64}$/i.test(env.DEVICE_RECOVERY_CHALLENGE_SECRET ?? ''),'NATIVE_CHALLENGE_SECRET_REQUIRED');
  for(const [index,key] of ['DEVICE_VERIFIER_DATABASE_URL','DEVICE_RECOVERY_DATABASE_URL'].entries()) {
    const url=new URL(env[key]);
    requireCondition(url.protocol==='postgresql:' && /^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname) &&
      url.port==='5432' && url.pathname==='/postgres' &&
      decodeURIComponent(url.username)===`${loginPairs[index].login}.${productionRef}` &&
      /^[a-f0-9]{64}$/.test(decodeURIComponent(url.password)) &&
      url.searchParams.get('sslmode')==='verify-full' && url.searchParams.get('sslrootcert')===runtimeCaPath &&
      [...url.searchParams].length===2,'NATIVE_RUNTIME_URL_MISMATCH');
  }
  requireCondition(new URL(env.DEVICE_VERIFIER_DATABASE_URL).hostname===new URL(env.DEVICE_RECOVERY_DATABASE_URL).hostname,
    'NATIVE_RUNTIME_ENDPOINT_MISMATCH');
  validateCa(readCa(runtimeCaPath,'utf8'));
}

export function writeRuntimeCa(env=process.env) {
  requireCondition(typeof env.SUPABASE_DB_CA_BASE64==='string' && /^[A-Za-z0-9+/=\r\n]+$/.test(env.SUPABASE_DB_CA_BASE64),'NATIVE_CA_ENV_REQUIRED');
  const pem=validateCa(Buffer.from(env.SUPABASE_DB_CA_BASE64,'base64').toString('utf8'));
  try { writeFileSync(runtimeCaPath,pem,{flag:'wx',mode:0o600}); }
  catch(error) {
    if(error.code!=='EEXIST') throw error;
    requireCondition(readFileSync(runtimeCaPath,'utf8')===pem,'NATIVE_EXISTING_CA_DIFFERS');
  }
  return {status:'ready',mode:'write-ca'};
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try {
    requireCondition(process.argv.length===3 && process.argv[2]==='write-ca','NATIVE_INVALID_MODE');
    process.stdout.write(JSON.stringify(writeRuntimeCa())+'\n');
  } catch(error) { process.stderr.write(JSON.stringify(safeFailure(error))+'\n'); process.exitCode=1; }
}
