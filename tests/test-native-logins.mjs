import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir,mkdtemp,writeFile,readFile,rm } from 'node:fs/promises';
import { resolve,join } from 'node:path';
import { rootCertificates } from 'node:tls';
import { test } from 'node:test';
import pg from 'pg';
import { createStack,waitFor } from './helpers/issue36-stack.mjs';
import { identity,fingerprint,runProvisioning,safeFailure,developmentRef,lockKey } from '../scripts/db/provision-core.mjs';
import { productionRef,productionSystemIdentifier,loginPairs,validateNativeTarget,generateSecrets,validateSecrets,
  nativePreflight,createNativeLogins,auditNativeLogins,verifyLoginConnections } from '../scripts/db/native-logins-core.mjs';
import { writePrivateJson,runtimeValues,runtimeCaPath,validateRuntimeEnvironment } from '../scripts/db/native-login-settings.mjs';
import { poolSession,main } from '../scripts/db/native-logins.mjs';

const rejected=code=>error=>error?.code===code;
const targetConfig={projectRef:productionRef,systemIdentifier:productionSystemIdentifier,database:{
  host:'aws-0-ap-northeast-1.pooler.supabase.com',port:5432,user:`postgres.${productionRef}`,database:'postgres',caFile:'not-opened'}};

test('native Hosted gate pins production identity and session pooler before connection',async()=>{
  assert.ok(validateNativeTarget(targetConfig,productionRef));
  for(const [config,ref] of [
    [targetConfig,developmentRef],
    [{...targetConfig,systemIdentifier:'1234567890123456789'},productionRef],
    [{...targetConfig,database:{...targetConfig.database,user:`postgres.${developmentRef}`}},productionRef],
    [{...targetConfig,database:{...targetConfig.database,port:6543}},productionRef],
    [{...targetConfig,database:{...targetConfig.database,host:`db.${productionRef}.supabase.co`,user:'postgres'}},productionRef],
  ]) assert.throws(()=>validateNativeTarget(config,ref));
  const previous=globalThis.fetch;
  let called=false;
  await mkdir('.runtime',{recursive:true});
  const directory=await mkdtemp(resolve('.runtime/native-target-test-'));
  const file=join(directory,'target.json');
  await writeFile(file,JSON.stringify(targetConfig));
  globalThis.fetch=async()=>{called=true;throw Error('No network permitted');};
  try {
    await assert.rejects(main(['preflight','--target',file,'--project-ref',developmentRef],{}));
    for(const env of [{PGOPTIONS:'-c default_transaction_read_only=on'},{NODE_TLS_REJECT_UNAUTHORIZED:'0'}]) {
      const code=env.PGOPTIONS?'PGOPTIONS_FORBIDDEN':'NATIVE_TLS_OVERRIDE_FORBIDDEN';
      await assert.rejects(main(['verify-runtime'],env),error=>error.safeReport?.code===code);
    }
    assert.equal(called,false);
  } finally { globalThis.fetch=previous;await rm(directory,{recursive:true,force:true}); }
});

test('required secrets must differ even when extra JSON fields are present',()=>{
  const secrets={devicePassword:'a'.repeat(64),recoveryPassword:'b'.repeat(64),challengeSecret:'c'.repeat(64)};
  assert.equal(validateSecrets(secrets),secrets);
  assert.equal(validateSecrets({...secrets,extra:'metadata'}).extra,'metadata');
  for(const key of ['recoveryPassword','challengeSecret']) {
    assert.throws(()=>validateSecrets({...secrets,[key]:secrets.devicePassword,extra:'d'.repeat(64)}),
      rejected('NATIVE_SECRETS_MUST_DIFFER'));
  }
});

test('native LOGIN follow-up: atomic creation, preserved bootstrap, real TLS and privilege audit', {timeout:600000},async t=>{
  await mkdir('.runtime',{recursive:true});
  const directory=await mkdtemp(resolve('.runtime/native-login-test-'));
  const stack=createStack(t.signal,{migrationThrough:'00000000000000'});
  const clients=[];
  let admin;
  let phase='bootstrap';
  try {
    await stack.start();
    const password=randomBytes(32).toString('hex');
    stack.query(`ALTER ROLE postgres PASSWORD '${password}'`);
    const relay=await stack.openPostgresRelay();
    const open=async()=>{
      const client=new pg.Client({host:'127.0.0.1',port:relay.port,user:'postgres',password,database:'postgres',ssl:false,query_timeout:90000});
      client.on('error',()=>{});await client.connect();clients.push(client);return client;
    };
    admin=await open();
    const systemIdentifier=(await admin.query('SELECT system_identifier::text AS id FROM pg_control_system()')).rows[0].id;
    const target={projectRef:productionRef,systemIdentifier};
    await runProvisioning(admin,{mode:'apply',target});
    await runProvisioning(admin,{mode:'activate-cron',target});
    const checkpoint=JSON.stringify((await admin.query('SELECT * FROM imahima_provisioning.state')).rows);
    const beforeFingerprint=await fingerprint(admin);
    let receipt;
    const secrets=generateSecrets();

    await t.test('preflight and target identity are read-only; bootstrap lock is shared',async()=>{
      assert.equal((await nativePreflight(admin,target)).status,'ready');
      await assert.rejects(nativePreflight(admin,{...target,systemIdentifier:'1234567890123456789'}),rejected('SYSTEM_IDENTIFIER_MISMATCH'));
      let queried=false;
      await assert.rejects(nativePreflight({query:async()=>{queried=true;}},{...target,projectRef:developmentRef}),rejected('NATIVE_PRODUCTION_TARGET_MISMATCH'));
      assert.equal(queried,false);
      const blocker=await open();
      await blocker.query('SELECT pg_advisory_lock($1,$2)',lockKey);
      try { await assert.rejects(nativePreflight(admin,target),rejected('CONCURRENT_RUNNER')); }
      finally { await blocker.query('SELECT pg_advisory_unlock($1,$2)',lockKey); }
      assert.equal(await fingerprint(admin),beforeFingerprint);
    });

    await t.test('second LOGIN failure rolls back BOTH roles and all grants',async()=>{
      const failing={query:async(sql,args)=>{
        if(sql.startsWith('CREATE ROLE imahima_logout_recovery_api_login')) throw Object.assign(new Error('injected'),{code:'P0001'});
        // No plaintext generated password is sent in DDL.
        if(sql.startsWith('CREATE ROLE')) assert.ok(!Object.values(secrets).some(value=>sql.includes(value)));
        return admin.query(sql,args);
      }};
      await assert.rejects(createNativeLogins(failing,{target,secrets,saveReceipt:async value=>{receipt=value;}}));
      assert.equal((await admin.query("SELECT count(*)::integer AS n FROM pg_roles WHERE rolname IN ('imahima_device_api_login','imahima_logout_recovery_api_login')")).rows[0].n,0);
      assert.equal(await fingerprint(admin),beforeFingerprint);
      assert.equal(JSON.stringify((await admin.query('SELECT * FROM imahima_provisioning.state')).rows),checkpoint);
    });

    await t.test('create succeeds once, checkpoints/history/structure remain unchanged',async()=>{
      const created=await createNativeLogins(admin,{target,secrets,saveReceipt:async value=>{
        assert.equal(JSON.stringify(value),JSON.stringify(receipt));
      }});
      assert.equal(created.status,'created');
      assert.equal((await auditNativeLogins(admin,{target,receipt})).status,'passed');
      assert.equal(JSON.stringify((await admin.query('SELECT * FROM imahima_provisioning.state')).rows),checkpoint);
      assert.equal((await admin.query('SELECT count(*)::integer AS n FROM supabase_migrations.schema_migrations')).rows[0].n,41);
      await assert.rejects(createNativeLogins(admin,{target,secrets,saveReceipt:async()=>{throw Error('must not overwrite');}}));
      await assert.rejects(runProvisioning(admin,{mode:'audit',target}),rejected('CATALOG_CHANGED_SINCE_CHECKPOINT'));
    });

    await t.test('unexpected grants/role membership and altered receipt are rejected',async()=>{
      await admin.query('GRANT SELECT ON public.profiles TO imahima_device_api_login');
      try { await assert.rejects(auditNativeLogins(admin,{target,receipt}),rejected('NATIVE_EXISTING_CATALOG_CHANGED')); }
      finally { await admin.query('REVOKE SELECT ON public.profiles FROM imahima_device_api_login'); }
      await admin.query('GRANT imahima_logout_recovery_verifier TO imahima_device_api_login WITH ADMIN FALSE,INHERIT FALSE,SET TRUE');
      try { await assert.rejects(auditNativeLogins(admin,{target,receipt}),rejected('NATIVE_ROLE_MEMBERSHIP')); }
      finally { await admin.query('REVOKE imahima_logout_recovery_verifier FROM imahima_device_api_login'); }
      await assert.rejects(auditNativeLogins(admin,{target,receipt:{...receipt,historyDigest:'0'.repeat(64)}}),rejected('NATIVE_RECEIPT_OR_BASELINE_MISMATCH'));
      assert.equal((await auditNativeLogins(admin,{target,receipt})).status,'passed');
    });

    phase='test-certificate-generation';
    const ca=stack.enableTestTls(directory);
    phase='test-tls-reload';
    await waitFor(()=>stack.query('SHOW ssl')==='on','owned TLS reload',t.signal,5000);
    const caFile=join(directory,'test-ca.crt');
    await writeFile(caFile,ca);
    const localUrl=(pair,pass=secrets[pair.passwordKey])=>{
      const url=new URL(`postgresql://localhost:${relay.port}/postgres`);
      url.username=pair.login;url.password=pass;
      url.searchParams.set('sslmode','verify-full');url.searchParams.set('sslrootcert',caFile);
      return url.href;
    };

    await t.test('actual server Pool validates TLS and SCRAM; both LOGINs have only SET access',async()=>{
      const report=await verifyLoginConnections({connectLogin:pair=>poolSession(localUrl(pair))});
      assert.equal(report.status,'passed');
      let unexpected;
      try {
        await assert.rejects(async()=>{unexpected=await poolSession(localUrl(loginPairs[0],randomBytes(32).toString('hex')));},error=>error.code==='28P01');
      } finally { await unexpected?.close(); }
      await assert.rejects(verifyLoginConnections({connectLogin:async()=>({
        client:{connection:{stream:{encrypted:false,authorized:false}}},close:async()=>{},
      })}),rejected('NATIVE_TLS_NOT_VERIFIED'));
    });

    await t.test('runtime verification independently rejects missing, revoked and extra RPC signatures for BOTH roles',async()=>{
      const verify=()=>verifyLoginConnections({connectLogin:pair=>poolSession(localUrl(pair))});
      for(const [pair,signature] of [
        [loginPairs[0],'push_private.open_device_generation(uuid,uuid,uuid,bigint,bytea)'],
        [loginPairs[1],'push_private.apply_scoped_logout_recovery(uuid,bigint,text,uuid,bytea,bytea)'],
      ]) {
        await admin.query(`REVOKE EXECUTE ON FUNCTION ${signature} FROM ${pair.verifier}`);
        try { await assert.rejects(verify(),rejected('NATIVE_VERIFIER_EXECUTE')); }
        finally { await admin.query(`GRANT EXECUTE ON FUNCTION ${signature} TO ${pair.verifier}`); }
        const oldName=signature.slice('push_private.'.length,signature.indexOf('('));
        await admin.query(`ALTER FUNCTION ${signature} RENAME TO audit_renamed_rpc`);
        try { await assert.rejects(verify(),rejected('NATIVE_VERIFIER_EXECUTE')); }
        finally { await admin.query(`ALTER FUNCTION ${signature.replace(oldName,'audit_renamed_rpc')} RENAME TO ${oldName}`); }
        await admin.query("CREATE FUNCTION push_private.audit_extra_rpc() RETURNS integer LANGUAGE sql AS 'SELECT 1'");
        try {
          await admin.query(`REVOKE ALL ON FUNCTION push_private.audit_extra_rpc() FROM PUBLIC,anon,authenticated,service_role;
            GRANT EXECUTE ON FUNCTION push_private.audit_extra_rpc() TO ${pair.verifier}`);
          await assert.rejects(verify(),rejected('NATIVE_VERIFIER_EXECUTE'));
        } finally { await admin.query('DROP FUNCTION push_private.audit_extra_rpc()'); }
        assert.equal((await verify()).status,'passed');
      }
      assert.equal((await auditNativeLogins(admin,{target,receipt})).status,'passed');
    });

    await t.test('runtime verification rejects missing push_private USAGE for either verifier',async()=>{
      const verify=()=>verifyLoginConnections({connectLogin:pair=>poolSession(localUrl(pair))});
      const checkpointBefore=(await admin.query('SELECT * FROM imahima_provisioning.state')).rows;
      for(const pair of loginPairs) {
        await admin.query(`REVOKE USAGE ON SCHEMA push_private FROM ${pair.verifier}`);
        try { await assert.rejects(verify(),rejected('NATIVE_VERIFIER_SCHEMA_USAGE')); }
        finally { await admin.query(`GRANT USAGE ON SCHEMA push_private TO ${pair.verifier}`); }
        assert.equal((await verify()).status,'passed');
      }
      assert.deepEqual((await admin.query('SELECT * FROM imahima_provisioning.state')).rows,checkpointBefore);
      assert.equal((await auditNativeLogins(admin,{target,receipt})).status,'passed');
    });

    await t.test('wrong CA and wrong server name fail real TLS handshakes',async()=>{
      for(const ssl of [
        {ca:rootCertificates[0],rejectUnauthorized:true,servername:'localhost'},
        {ca,rejectUnauthorized:true,servername:'wrong.invalid'},
      ]) {
        const client=new pg.Client({host:'127.0.0.1',port:relay.port,user:loginPairs[0].login,
          password:secrets.devicePassword,database:'postgres',ssl,connectionTimeoutMillis:5000});
        client.on('error',()=>{});
        try { await assert.rejects(client.connect()); }
        finally { await client.end().catch(()=>{}); }
      }
    });

    await t.test('private secret output cannot overwrite; Railway URLs pin verified TLS and Linux CA path',async()=>{
      const file=join(directory,'secrets.json');
      writePrivateJson(file,secrets);
      assert.ok((await readFile(file,'utf8')).includes(secrets.devicePassword));
      assert.throws(()=>writePrivateJson(file,generateSecrets()));
      const values=runtimeValues({...targetConfig,database:{...targetConfig.database,caFile}},secrets);
      assert.equal(new URL(values.DEVICE_VERIFIER_DATABASE_URL).searchParams.get('sslrootcert'),runtimeCaPath);
      assert.ok(validateRuntimeEnvironment({...values,SUPABASE_URL:`https://${productionRef}.supabase.co`},()=>ca)===undefined);
      assert.throws(()=>validateRuntimeEnvironment({...values,SUPABASE_URL:`https://${productionRef}.supabase.co`,NODE_TLS_REJECT_UNAUTHORIZED:'0'},()=>ca));
      const bad={...values,SUPABASE_URL:`https://${productionRef}.supabase.co`};
      bad.DEVICE_RECOVERY_DATABASE_URL=bad.DEVICE_RECOVERY_DATABASE_URL.replace('verify-full','no-verify');
      assert.throws(()=>validateRuntimeEnvironment(bad,()=>ca));
      const report=JSON.stringify(safeFailure(Object.assign(new Error(Object.values(values).join(' ')),{code:'28P01'})));
      assert.ok(!Object.values(secrets).some(value=>report.includes(value)));
      assert.ok(!report.includes('postgresql://'));
    });

    await t.test('final native audit preserves the ORIGINAL checkpoint and active cron',async()=>{
      assert.equal((await auditNativeLogins(admin,{target,receipt})).existingCatalog,'unchanged');
      assert.equal(JSON.stringify((await admin.query('SELECT * FROM imahima_provisioning.state')).rows),checkpoint);
      assert.equal((await admin.query('SELECT active FROM cron.job')).rows[0].active,true);
      assert.equal((await admin.query('SELECT count(*)::integer AS n FROM auth.users')).rows[0].n,0);
      await identity(admin,target);
    });
  } catch(error) {
    // Never let node:test serialize a raw pg error/SQL/connection object.
    throw new Error(JSON.stringify({...safeFailure(error),phase}));
  } finally {
    for(const client of clients) await client.end().catch(()=>{});
    await stack.stop();
    await rm(directory,{recursive:true,force:true});
  }
});
