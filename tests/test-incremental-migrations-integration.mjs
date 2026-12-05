import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync,mkdtempSync,rmSync,mkdirSync,copyFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {pathToFileURL} from 'node:url';
import {sep,join} from 'node:path';
import {tmpdir} from 'node:os';
import pg from 'pg';
import {createStack} from './helpers/issue36-stack.mjs';
import {loadIncrementalPlan,runIncremental} from '../scripts/db/incremental-core.mjs';
import {lockKey,safeFailure} from '../scripts/db/provision-core.mjs';
import {explainLegacyHistory} from '../scripts/db/history-format.mjs';

test('isolated PostgreSQL 17: incremental apply, failures, reconnect, locking and audit',{timeout:600000},async t=>{
  const stack=createStack(t.signal,{migrationThrough:'20261212000000'});
  const loaded=loadIncrementalPlan('scripts/db/plans/issue72.json');
  const clients=[];let relay;
  try{
    await stack.start();relay=await stack.openPostgresRelay();
    const connect=async extra=>{
      const c=new pg.Client({host:'127.0.0.1',port:relay.port,user:'postgres',database:'postgres',ssl:false,
        connectionTimeoutMillis:10000,query_timeout:90000,...extra});
      c.on('error',()=>{});await c.connect();clients.push(c);return c;
    };
    const c=await connect(),observer=await connect();
    const systemIdentifier=(await c.query('SELECT system_identifier::text AS id FROM pg_control_system()')).rows[0].id;
    const target={projectRef:'abcdefghijklmnopqrst',systemIdentifier};
    const run=(mode,client=c,override={})=>runIncremental(client,{mode,target,loaded,...override});
    await c.query('CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY,name text,statements text[])');
    for(const e of loaded.ledger.slice(0,41))await c.query('INSERT INTO supabase_migrations.schema_migrations VALUES($1,$2,$3)',[e.version,e.name,[e.sql]]);
    const originalFunctions=[];
    for(const f of loaded.plan.baselineFunctions)originalFunctions.push((await c.query('SELECT pg_get_functiondef(to_regprocedure($1)) AS sql',[f.signature])).rows[0].sql);
    const count=async()=>Number((await observer.query('SELECT count(*) AS n FROM supabase_migrations.schema_migrations')).rows[0].n);
    const settings=async()=>(await observer.query("SELECT to_regclass('notification_settings_private.settings') AS relation")).rows[0].relation;
    const reset=async()=>{
      await observer.query(`DROP FUNCTION IF EXISTS public.validate_chat_message_notification_v2(uuid,uuid);
        DROP FUNCTION IF EXISTS public.notification_settings_for_user(uuid,jsonb);
        DROP SCHEMA IF EXISTS notification_settings_private CASCADE;
        REVOKE UPDATE(room_name) ON public.rooms FROM service_role;
        DELETE FROM supabase_migrations.schema_migrations WHERE version>='20261213000000'`);
      for(const sql of originalFunctions)await observer.query(sql);
      assert.equal(await count(),41);
      assert.equal((await run('preflight')).pending,3);
    };
    const proxy=(client,intercept)=>({query:async(sql,args)=>intercept(sql,args,()=>client.query(sql,args)),end:()=>client.end()});

    await t.test('PostgreSQL reproduces every legacy hash and UTF8 JSON escaping',async()=>{
      for(const e of loaded.ledger.slice(0,23)){
        const values=explainLegacyHistory(e)[0].values;
        const {rows:[r]}=await c.query("SELECT encode(sha256(convert_to(to_jsonb($1::text[])::text,'UTF8')),'hex') AS hash",[values]);
        assert.equal(r.hash,e.sharedHistorySha256);
      }
    });
    await t.test('preflight/audit never write; wrong system identifier and role are rejected',async()=>{
      const readOnly=await connect({options:'-c default_transaction_read_only=on'});
      assert.equal((await run('preflight',readOnly)).pending,3);
      assert.equal(await count(),41);
      await assert.rejects(run('audit',readOnly),e=>e.code==='AUDIT_REQUIRES_COMPLETE_PLAN');
      await assert.rejects(run('apply',c,{target:{...target,systemIdentifier:'9999999999999999999'}}),e=>e.code==='SYSTEM_IDENTIFIER_MISMATCH');
      const wrongRole=await connect({user:'supabase_admin'});
      await assert.rejects(run('apply',wrongRole),e=>e.code==='DATABASE_IDENTITY_OR_VERSION_MISMATCH');
      assert.equal(await count(),41);
    });
    await t.test('history source/name/gaps/unknown versions and hostile history triggers block apply',async()=>{
      const e=loaded.ledger[0];
      for(const assignment of ["name='wrong'","statements=ARRAY['SELECT 1']","version='unknown'"]){
        await observer.query('BEGIN');
        await observer.query(`UPDATE supabase_migrations.schema_migrations SET ${assignment} WHERE version=$1`,[e.version]);
        // Use same session: uncommitted adversarial fixture remains isolated.
        await observer.query('COMMIT');
        await assert.rejects(run('apply'),e=>e.code==='HISTORY_NOT_EXACT_LEDGER_PREFIX');
        await observer.query('DELETE FROM supabase_migrations.schema_migrations WHERE version=$1 OR version=$2',[e.version,'unknown']);
        await observer.query('INSERT INTO supabase_migrations.schema_migrations VALUES($1,$2,$3)',[e.version,e.name,[e.sql]]);
      }
      await observer.query(`CREATE FUNCTION public.incremental_test_trigger() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RETURN NEW; END$$;
        CREATE TRIGGER history_tamper BEFORE INSERT ON supabase_migrations.schema_migrations FOR EACH ROW EXECUTE FUNCTION public.incremental_test_trigger()`);
      await assert.rejects(run('apply'),e=>e.code==='HISTORY_TABLE_SHAPE_MISMATCH');
      await observer.query('DROP TRIGGER history_tamper ON supabase_migrations.schema_migrations; DROP FUNCTION public.incremental_test_trigger()');
      assert.equal(await count(),41);
    });
    await t.test('session advisory lock excludes another runner and the bootstrap lock',async()=>{
      await observer.query('SELECT pg_advisory_lock($1,$2)',lockKey);
      await assert.rejects(run('apply'),e=>e.code==='MIGRATION_LOCK_BUSY');
      await observer.query('SELECT pg_advisory_unlock($1,$2)',lockKey);
      assert.equal((await run('preflight')).pending,3);
    });
    await t.test('failure after DDL rolls back its migration; committed prefix resumes safely',async()=>{
      const failing=proxy(c,async(sql,args,next)=>{
        if(sql.startsWith('INSERT INTO supabase_migrations')&&args[0]===loaded.ledger[42].version)return c.query('SELECT 1/0');
        return next();
      });
      await assert.rejects(run('apply',failing),e=>e.code==='22012');
      assert.equal(await count(),42);assert.equal(await settings(),null);
      assert.equal((await run('preflight')).pending,2);
      assert.equal((await run('apply')).applied,44);assert.equal((await run('audit')).status,'passed');
      await reset();
    });
    await t.test('failure after history INSERT but before COMMIT rolls back SQL and record',async()=>{
      const failing=proxy(c,async(sql,args,next)=>sql==='COMMIT'?c.query('SELECT 1/0'):next());
      await assert.rejects(run('apply',failing),e=>e.code==='22012');
      assert.equal(await count(),41);assert.equal((await run('preflight')).pending,3);
    });
    await t.test('migration error remains primary when advisory unlock also fails',async()=>{
      const broken=await connect();
      const unlockError=Object.assign(new Error('synthetic unlock transport failure'),{code:'08006'});
      let migrationError;
      const failing=proxy(broken,async(sql,args,next)=>{
        if(sql.startsWith('INSERT INTO supabase_migrations')){
          try { await broken.query('SELECT 1/0'); } catch(error) { migrationError=error;throw error; }
        }
        if(sql.startsWith('SELECT pg_advisory_unlock'))throw unlockError;
        return next();
      });
      try {
        await assert.rejects(run('apply',failing),error=>{
          assert.equal(error,migrationError);
          assert.equal(error.code,'22012');
          assert.deepEqual(error.cleanupErrors,[unlockError]);
          assert.deepEqual(safeFailure(error),{status:'failed',code:'DATABASE_OR_EXECUTION_FAILURE',sqlstate:'22012'});
          return true;
        });
        await assert.rejects(broken.query('SELECT 1'));
        assert.equal(await count(),41);
        assert.equal((await run('preflight')).pending,3);
      } finally { await broken.end(); }
    });
    await t.test('unlock failure after a successful preflight is still propagated and closes the session',async()=>{
      const broken=await connect();
      const unlockError=Object.assign(new Error('synthetic unlock transport failure'),{code:'08006'});
      const failing=proxy(broken,async(sql,args,next)=>{
        if(sql.startsWith('SELECT pg_advisory_unlock'))throw unlockError;
        return next();
      });
      try {
        await assert.rejects(run('preflight',failing),error=>error===unlockError);
        await assert.rejects(broken.query('SELECT 1'));
        assert.equal((await run('preflight')).pending,3);
      }
      finally { await broken.end(); }
    });
    await t.test('real backend termination before record rolls back; a new session resumes',{timeout:20000},async()=>{
      const victim=await connect({query_timeout:3000});
      const pid=(await victim.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      const failing=proxy(victim,async(sql,args,next)=>{
        if(sql.startsWith('INSERT INTO supabase_migrations')){
          await observer.query('SELECT pg_terminate_backend($1)',[pid]);
          // The test relay's nc may retain stdin after a server FATAL; explicitly
          // sever the client socket as well to model an actual broken transport.
          victim.connection.stream.destroy();
        }
        return next();
      });
      await assert.rejects(run('apply',failing));
      assert.equal(await count(),41);assert.equal((await run('preflight')).pending,3);
    });
    await t.test('lost COMMIT acknowledgement is resolved from exact history on reconnect',async()=>{
      const victim=await connect();let lost=false;
      const failing=proxy(victim,async(sql,args,next)=>{
        const value=await next();
        if(sql==='COMMIT'&&!lost){lost=true;await victim.end();throw Object.assign(new Error('synthetic transport loss'),{code:'ECONNRESET'});}
        return value;
      });
      await assert.rejects(run('apply',failing));
      assert.equal(await count(),42);assert.equal((await run('preflight')).pending,2);
      await run('apply');assert.equal((await run('audit')).status,'passed');
      await reset();
    });
    await t.test('normal populated upgrade preserves data; repeat apply never executes migration SQL',async()=>{
      await observer.query(`INSERT INTO auth.users(id,raw_user_meta_data) VALUES
        ('a7211111-1111-4111-8111-111111111111','{"username":"Before upgrade"}');
        INSERT INTO public.rooms(id,room_name,room_key,mvp_managed) VALUES
        ('a7244444-4444-4444-8444-444444444444',repeat('L',100),'OldAb2',true)`);
      const preserved=(await observer.query('SELECT id,room_name,room_key FROM public.rooms')).rows;
      assert.equal((await run('apply')).status,'applied');
      assert.deepEqual((await observer.query('SELECT id,room_name,room_key FROM public.rooms')).rows,preserved);
      const guarded=proxy(c,async(sql,args,next)=>{assert.ok(!sql.includes('GRANT UPDATE (room_name)')&&!sql.startsWith('INSERT INTO supabase_migrations'),'No migration replay');return next();});
      assert.equal((await run('apply',guarded)).status,'already_applied');
      assert.equal((await run('audit')).status,'passed');assert.equal(await count(),44);
    });
    await t.test('post-apply catalog drift is rejected by audit',async()=>{
      await observer.query('GRANT EXECUTE ON FUNCTION public.notification_settings_for_user(uuid,jsonb) TO anon');
      await assert.rejects(run('audit'),e=>e.code==='FUNCTION_POSTCONDITION_MISMATCH');
      await observer.query('REVOKE EXECUTE ON FUNCTION public.notification_settings_for_user(uuid,jsonb) FROM anon');
      assert.equal((await run('audit')).status,'passed');
      await observer.query("ALTER FUNCTION public.notification_settings_for_user(uuid,jsonb) SET search_path=public");
      await assert.rejects(run('audit'),e=>e.code==='FUNCTION_POSTCONDITION_MISMATCH');
      await observer.query("ALTER FUNCTION public.notification_settings_for_user(uuid,jsonb) SET search_path=''");
      assert.equal((await run('audit')).status,'passed');
    });
    await t.test('real TLS accepts trusted CA and hostname; wrong CA/hostname fail',async()=>{
      const dir=mkdtempSync(join(tmpdir(),'imahima-incremental-tls-'));
      try{
        const ca=stack.enableTestTls(dir);
        await connect({ssl:{ca,rejectUnauthorized:true,servername:'localhost'}});
        await assert.rejects(connect({ssl:{ca,rejectUnauthorized:true,servername:'wrong.example.invalid'}}));
        await assert.rejects(connect({ssl:{rejectUnauthorized:true,servername:'localhost'}}));
      }finally{rmSync(dir,{recursive:true,force:true});}
    });
    await t.test('same runner accepts a separately pinned future plan starting at 44',async()=>{
      const dir=mkdtempSync(join(tmpdir(),'imahima-incremental-future-'));
      try{
        const migrations=join(dir,'migrations');mkdirSync(migrations);
        const data=JSON.parse(readFileSync('supabase/management/migration-ledger.json','utf8'));
        for(const e of data.migrations)copyFileSync(join('supabase/migrations',e.file),join(migrations,e.file));
        const sql='BEGIN;\nCREATE TABLE public.incremental_future_probe(id integer PRIMARY KEY);\nCOMMIT;\n';
        const hash=(value,kind='sha256')=>createHash(kind).update(value).digest('hex');
        const entry={version:'20990101000000',name:'future_probe',file:'20990101000000_future_probe.sql',dependsOn:[loaded.ledger.at(-1).version],
          gitBlob:hash(Buffer.concat([Buffer.from(`blob ${Buffer.byteLength(sql)}\0`),Buffer.from(sql)]),'sha1'),sourceSha256:hash(sql),sharedHistorySha256:null,
          apply:{role:'postgres',transaction:'required',preconditions:['Isolated future plan fixture only']}};
        data.migrations.push(entry);writeFileSync(join(migrations,entry.file),sql);
        const ledgerPath=join(dir,'ledger.json');writeFileSync(ledgerPath,JSON.stringify(data));
        const finalFunctions=new Map(loaded.plan.baselineFunctions.map(f=>[f.signature,f]));
        for(const s of loaded.plan.steps)for(const f of s.functions)finalFunctions.set(f.signature,f);
        const plan={schemaVersion:1,id:'future_fixture',baselineCount:44,endCount:45,ledgerSha256:hash(JSON.stringify(data.migrations)),
          baselineFunctions:[...finalFunctions.values()],steps:[{version:entry.version,functions:[]}]};
        const planPath=join(dir,'plan.json');writeFileSync(planPath,JSON.stringify(plan));
        const future=loadIncrementalPlan(planPath,{ledger:pathToFileURL(ledgerPath),directory:pathToFileURL(migrations+sep)});
        assert.equal((await run('preflight',c,{loaded:future})).pending,1);
        assert.equal((await run('apply',c,{loaded:future})).applied,45);
        assert.equal((await run('apply',c,{loaded:future})).status,'already_applied');
        assert.equal((await run('audit',c,{loaded:future})).status,'passed');
        assert.ok((await observer.query("SELECT to_regclass('public.incremental_future_probe') AS relation")).rows[0].relation);
      }finally{rmSync(dir,{recursive:true,force:true});}
    });
  }finally{
    for(const c of clients)await c.end().catch(()=>{});
    if(relay)await relay.close();await stack.stop();
  }
});
