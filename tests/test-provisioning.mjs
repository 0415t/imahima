import assert from 'node:assert/strict';
import { createHash,randomBytes } from 'node:crypto';
import { mkdtemp,readFile,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import pg from 'pg';
import { createStack } from './helpers/issue36-stack.mjs';
import { developmentRef,lockKey,validateHostedTarget,runProvisioning,safeFailure } from '../scripts/db/provision-core.mjs';
import { main } from '../scripts/db/provision.mjs';
import { applyRecorded } from '../verification/issue35/sql-transactions.mjs';

const ref='abcdefghijklmnopqrst';
const validTarget={projectRef:ref,systemIdentifier:'1234567890123456789',
  database:{host:`db.${ref}.supabase.co`,port:5432,user:'postgres',database:'postgres',caFile:'test-ca.pem'}};
const refusal = code => error => error?.code===code;

test('Hosted target gate rejects development, wrong project, endpoint and pool mode before transport',()=>{
  assert.deepEqual(validateHostedTarget(validTarget,ref),validTarget);
  for(const [target,expected] of [
    [validTarget,developmentRef],
    [{...validTarget,projectRef:'bbbbbbbbbbbbbbbbbbbb'},ref],
    [{...validTarget,database:{...validTarget.database,host:`db.${developmentRef}.supabase.co`}},ref],
    [{...validTarget,database:{...validTarget.database,host:'127.0.0.1'}},ref],
    [{...validTarget,database:{...validTarget.database,port:6543}},ref],
    [{...validTarget,database:{...validTarget.database,host:'aws-0-ap-northeast-1.pooler.supabase.com',user:`postgres.${developmentRef}`}},ref],
    [{...validTarget,systemIdentifier:''},ref],
  ]) assert.throws(()=>validateHostedTarget(target,expected));
  const pool={...validTarget,database:{...validTarget.database,
    host:'aws-0-ap-northeast-1.pooler.supabase.com',user:`postgres.${ref}`}};
  assert.equal(validateHostedTarget(pool,ref).database.user,`postgres.${ref}`);
  const secret='password-must-not-appear';
  assert.ok(!JSON.stringify(safeFailure(Object.assign(new Error(secret),{detail:secret,query:secret,code:'P0001'}))).includes(secret));
});

test('CLI rejects unsafe targets and API mismatch before database transport, ignoring ordinary environment',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'imahima-provision-test-'));
  const targetPath=join(directory,'target.json');
  const caFile=join(directory,'test-ca.crt');
  const previousFetch=globalThis.fetch;
  let requests=0;
  const env={IMAHIMA_PROVISION_DB_PASSWORD:'synthetic-password-only',IMAHIMA_PROVISION_API_KEY:'synthetic-api-key-only',
    PGHOST:`db.${developmentRef}.supabase.co`,SUPABASE_URL:`https://${developmentRef}.supabase.co`};
  try {
    await writeFile(caFile,'-----BEGIN CERTIFICATE-----\nnot-used-for-TLS\n-----END CERTIFICATE-----');
    await writeFile(targetPath,JSON.stringify({...validTarget,database:{...validTarget.database,caFile}}));
    globalThis.fetch=async url=>{
      requests++;
      assert.equal(url,`https://${ref}.supabase.co/auth/v1/settings`);
      return {status:200,headers:new Headers({'sb-project-ref':developmentRef}),json:async()=>({disable_signup:true})};
    };
    await assert.rejects(main(['preflight','--target',targetPath,'--project-ref',developmentRef],env),refusal('FORBIDDEN_PROJECT_REF'));
    assert.equal(requests,0);
    const args=['preflight','--target',targetPath,'--project-ref',ref];
    await assert.rejects(main(args,{...env,NODE_TLS_REJECT_UNAUTHORIZED:'0'}),refusal('TLS_OVERRIDE_FORBIDDEN'));
    await assert.rejects(main(args,{...env,PGOPTIONS:'-c default_transaction_read_only=on'}),refusal('PGOPTIONS_FORBIDDEN'));
    const previous=process.env.PGOPTIONS;
    try {
      process.env.PGOPTIONS='-c role=postgres';
      await assert.rejects(main(args,env),refusal('PGOPTIONS_FORBIDDEN'));
    } finally {
      if(previous===undefined) delete process.env.PGOPTIONS; else process.env.PGOPTIONS=previous;
    }
    assert.equal(requests,0);
    await assert.rejects(main(['preflight','--target',targetPath,'--project-ref',ref],env),refusal('API_PROJECT_REF_MISMATCH'));
    assert.equal(requests,1);
    globalThis.fetch=async()=>({status:200,headers:new Headers({'sb-project-ref':ref}),json:async()=>({disable_signup:false})});
    await assert.rejects(main(['apply','--target',targetPath,'--project-ref',ref],env),refusal('SIGNUP_MUST_BE_DISABLED'));
  } finally {
    globalThis.fetch=previousFetch;
    await rm(directory,{recursive:true,force:true});
  }
});

test('owned isolated Supabase: fresh provisioning, atomic failures, resume, guards and audit', {timeout:600000},async t=>{
  // Existing stack owns tmpfs/internal network/resources. Empty ledger prefix
  // starts real GoTrue without applying migrations; no Hosted address is used.
  const stack=createStack(t.signal,{migrationThrough:'00000000000000'});
  const clients=[];
  let relay;
  try {
    await stack.start();
    const password=randomBytes(24).toString('hex');
    stack.query(`ALTER ROLE postgres PASSWORD '${password}';`);
    relay=await stack.openPostgresRelay();
    const connect=async()=>{
      const client=new pg.Client({host:'127.0.0.1',port:relay.port,user:'postgres',password,database:'postgres',ssl:false,
        connectionTimeoutMillis:10000,query_timeout:90000});
      client.on('error',()=>{});
      await client.connect(); clients.push(client); return client;
    };
    const client=await connect();
    const systemIdentifier=(await client.query('SELECT system_identifier::text AS id FROM pg_control_system()')).rows[0].id;
    const target={projectRef:ref,systemIdentifier};
    const run=(mode,extra={},transport=client)=>runProvisioning(transport,{mode,target,...extra});
    const history=async()=>Number((await client.query('SELECT count(*) AS n FROM supabase_migrations.schema_migrations')).rows[0].n);

    await t.test('preflight is read-only and refuses wrong database identity',async()=>{
      assert.equal((await run('preflight')).pending,41);
      assert.equal((await client.query("SELECT to_regclass('imahima_provisioning.state') AS state")).rows[0].state,null);
      await assert.rejects(run('apply',{target:{...target,systemIdentifier:'1234567890123456789'}}),refusal('SYSTEM_IDENTIFIER_MISMATCH'));
      let queried=false;
      await assert.rejects(run('apply',{target:{...target,projectRef:developmentRef}},
        {query:async()=>{queried=true;throw Error('Must not connect');}}),refusal('FORBIDDEN_PROJECT_REF'));
      assert.equal(queried,false);
    });

    await t.test('another session owns bootstrap lock',async()=>{
      const blocker=await connect();
      await blocker.query('SELECT pg_advisory_lock($1,$2)',lockKey);
      try { await assert.rejects(run('apply'),refusal('CONCURRENT_RUNNER')); }
      finally { await blocker.query('SELECT pg_advisory_unlock($1,$2)',lockKey); }
    });

    await t.test('history INSERT failure rolls back migration 21 DDL, classification and checkpoint',async()=>{
      const committed=[];
      const sentinel=Object.assign(new Error('synthetic secret error detail'),{code:'P0001'});
      const failing={query:async(sql,args)=>{
        if(sql.startsWith('insert into supabase_migrations.schema_migrations') && args[0]==='20261116000000') {
          throw sentinel;
        }
        return client.query(sql,args);
      }};
      await assert.rejects(run('apply',{onProgress:x=>committed.push(x.applied)},failing),error=>error===sentinel);
      assert.equal(await history(),20);
      assert.equal(committed.at(-1),20);
      assert.equal((await client.query('SELECT applied_count FROM imahima_provisioning.state')).rows[0].applied_count,20);
      assert.equal((await client.query("SELECT count(*)::integer AS n FROM pg_attribute WHERE attrelid='public.rooms'::regclass AND attname='mvp_managed'")).rows[0].n,0);
      assert.equal((await client.query('SELECT active FROM cron.job')).rows[0].active,false);
      assert.equal((await run('preflight')).pending,21);
      await assert.rejects(run('audit'),refusal('AUDIT_REQUIRES_COMPLETE_BOOTSTRAP'));
      await assert.rejects(run('apply'),refusal('EXPLICIT_RESUME_REQUIRED'));
    });

    await t.test('zero-row history INSERT rolls back real DDL and checkpoint; nonempty rule is refused',async()=>{
      const before=(await client.query('SELECT * FROM imahima_provisioning.state')).rows;
      const rows=await history();
      let committed=false;
      await client.query('CREATE RULE suppress_history AS ON INSERT TO supabase_migrations.schema_migrations DO INSTEAD NOTHING');
      try {
        await assert.rejects(run('preflight'),refusal('HISTORY_TABLE_SHAPE_OR_OWNER_MISMATCH'));
        await assert.rejects(applyRecorded(client,{
          version:'20990101000000',name:'rollback_probe',sql:'CREATE TABLE public.rollback_probe(id integer);',
          beforeRecord:()=>client.query('UPDATE imahima_provisioning.state SET applied_count=21'),
          onCommitted:()=>{committed=true;},
        }),/History INSERT must affect exactly one row/);
        assert.equal(committed,false);
        assert.equal((await client.query("SELECT to_regclass('public.rollback_probe') AS present")).rows[0].present,null);
        assert.equal(await history(),rows);
        assert.deepEqual((await client.query('SELECT * FROM imahima_provisioning.state')).rows,before);
      } finally { await client.query('DROP RULE suppress_history ON supabase_migrations.schema_migrations'); }
    });

    await t.test('catalog drift and a missing historical version prevent resume',async()=>{
      const before=(await client.query('SELECT * FROM imahima_provisioning.state')).rows;
      for(const table of ['public.profiles','imahima_provisioning.state']) {
        await client.query(`CREATE RULE suppress_update AS ON UPDATE TO ${table} DO INSTEAD NOTHING`);
        try {
          for(const enabled of ['DISABLE','ENABLE ALWAYS']) {
            await client.query(`ALTER TABLE ${table} ${enabled} RULE suppress_update`);
            await assert.rejects(run('preflight'),refusal('UNEXPECTED_REWRITE_RULE'));
          }
        } finally { await client.query(`DROP RULE suppress_update ON ${table}`); }
      }
      assert.deepEqual((await client.query('SELECT * FROM imahima_provisioning.state')).rows,before);
      await client.query('ALTER TABLE public.profiles DISABLE ROW LEVEL SECURITY');
      try { await assert.rejects(run('apply',{resume:true}),refusal('CATALOG_CHANGED_SINCE_CHECKPOINT')); }
      finally { await client.query('ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY'); }
      await client.query('GRANT SELECT ON imahima_provisioning.state TO authenticated');
      try { await assert.rejects(run('preflight'),refusal('CATALOG_CHANGED_SINCE_CHECKPOINT')); }
      finally { await client.query('REVOKE SELECT ON imahima_provisioning.state FROM authenticated'); }
      const row=(await client.query("DELETE FROM supabase_migrations.schema_migrations WHERE version='20261006000000' RETURNING *")).rows[0];
      try { await assert.rejects(run('preflight'),refusal('HISTORY_NOT_EXACT_LEDGER_PREFIX')); }
      finally { await client.query('INSERT INTO supabase_migrations.schema_migrations(version,name,statements) VALUES($1,$2,$3)',[row.version,row.name,row.statements]); }
      await client.query("UPDATE supabase_migrations.schema_migrations SET statements=ARRAY['-- changed SQL'] WHERE version=$1",[row.version]);
      try { await assert.rejects(run('apply',{resume:true}),refusal('HISTORY_NOT_EXACT_LEDGER_PREFIX')); }
      finally { await client.query('UPDATE supabase_migrations.schema_migrations SET statements=$1 WHERE version=$2',[row.statements,row.version]); }
      await client.query("INSERT INTO supabase_migrations.schema_migrations VALUES('20990101000000','unknown',ARRAY['-- unknown SQL'])");
      try { await assert.rejects(run('apply',{resume:true}),refusal('HISTORY_NOT_EXACT_LEDGER_PREFIX')); }
      finally { await client.query("DELETE FROM supabase_migrations.schema_migrations WHERE version='20990101000000'"); }
    });

    await t.test('lost successful COMMIT response stops without replay and leaves durable prefix',async()=>{
      let lose=false;
      const committed=[];
      const losing={query:async(sql,args)=>{
        if(sql.startsWith('insert into supabase_migrations.schema_migrations') && args[0]==='20261126000000') lose=true;
        const result=await client.query(sql,args);
        if(sql==='COMMIT' && lose) { lose=false;throw new Error('Simulated lost COMMIT reply'); }
        return result;
      }};
      await assert.rejects(run('apply',{resume:true,onProgress:x=>committed.push(x.applied)},losing));
      assert.equal(await history(),25);
      assert.equal(committed.at(-1),24);
      assert.equal((await client.query('SELECT applied_count FROM imahima_provisioning.state')).rows[0].applied_count,25);
      assert.equal((await run('preflight')).pending,16);
    });

    await t.test('resume completes only remaining versions; second apply cannot replay',async()=>{
      const committed=[];
      assert.equal((await run('apply',{resume:true,onProgress:x=>committed.push(x.applied)})).applied,41);
      assert.deepEqual(committed,Array.from({length:16},(_,i)=>i+26));
      assert.equal(await history(),41);
      await assert.rejects(run('apply'),refusal('EXPLICIT_RESUME_REQUIRED'));
      assert.equal((await run('apply',{resume:true})).applied,41);
      assert.equal(await history(),41);
    });

    await t.test('read-only audit verifies full schema; cron activation is separate and checkpointed',async()=>{
      const before=(await client.query('SELECT * FROM imahima_provisioning.state')).rows;
      const report=await run('audit');
      assert.equal(report.status,'passed');
      assert.equal(report.audit.cronActive,false);
      // Reproduce the original f9ed3ae fingerprint without the new rule guard.
      const sql=await readFile(new URL('../scripts/db/provision-catalog.sql',import.meta.url),'utf8');
      const catalog=(await client.query(sql)).rows[0].catalog;
      const cron=(await client.query('SELECT jobname,database,username,schedule,active,command FROM cron.job ORDER BY jobid')).rows;
      const legacyHash=createHash('sha256').update(catalog+JSON.stringify(cron)).digest('hex');
      assert.equal(before[0].catalog_hash,legacyHash);
      assert.deepEqual((await client.query('SELECT * FROM imahima_provisioning.state')).rows,before);
      assert.equal((await run('activate-cron')).cronActive,true);
      const activated=(await client.query('SELECT * FROM imahima_provisioning.state')).rows;
      await assert.rejects(run('apply',{resume:true}),refusal('APPLY_CRON_ALREADY_ACTIVE_USE_AUDIT'));
      assert.deepEqual((await client.query('SELECT * FROM imahima_provisioning.state')).rows,activated);
      assert.equal((await client.query('SELECT active FROM cron.job')).rows[0].active,true);
      assert.equal((await run('audit')).audit.cronActive,true);
      // Scheduler is intentionally disabled by createStack. Activation does not
      // establish Hosted worker timing; run exactly the expiry function locally.
      await client.query('SELECT public.auto_expire_free_status()');
      assert.equal((await run('audit')).status,'passed');
    });

    await t.test('populated bootstrap is refused without deleting data',async()=>{
      const id='11111111-1111-4111-8111-111111111111';
      stack.query(`INSERT INTO auth.users(id,raw_user_meta_data) VALUES('${id}','{"username":"Runner test"}');`);
      await assert.rejects(run('preflight'),refusal('BOOTSTRAP_DATA_NOT_EMPTY'));
      assert.equal((await client.query('SELECT count(*)::integer AS n FROM auth.users')).rows[0].n,1);
    });
  } finally {
    for(const client of clients) await client.end().catch(()=>{});
    await stack.stop();
  }
});
