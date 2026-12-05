import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,readFileSync,writeFileSync,unlinkSync,rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadMigrationLedger} from '../scripts/db/ledger.mjs';
import {explainLegacyHistory,historyHash} from '../scripts/db/history-format.mjs';
import {loadIncrementalPlan,checkedMigrationBody} from '../scripts/db/incremental-core.mjs';
import {main} from '../scripts/db/incremental.mjs';
import {safeFailure} from '../scripts/db/provision-core.mjs';

const planPath='scripts/db/plans/issue72.json';
test('migration transaction owner cannot be escaped by ABORT, role changes or nested control',()=>{
  for(const body of ['ABORT;','SET ROLE other;','SET SESSION AUTHORIZATION other;','RESET ALL;','COMMIT;','SAVEPOINT a;']){
    assert.throws(()=>checkedMigrationBody('BEGIN;\n'+body+'\nCOMMIT;'));
  }
  assert.ok(checkedMigrationBody("BEGIN; DO $$ BEGIN PERFORM 'ABORT;'; END $$; COMMIT;").includes("'ABORT;'"));
});
test('quoted SET and RESET targets cannot bypass the session identity guard',()=>{
  for(const body of [
    'SET LOCAL "role" TO service_role;', 'SET SESSION "role" = service_role;',
    'SET "session_authorization" TO postgres;', 'SET LOCAL session_authorization TO postgres;',
    'RESET "role";', 'RESET "session_authorization";', 'RESET session_authorization;',
    'SET /* outer /* nested */ comment */ LOCAL "role" TO service_role;',
    String.raw`SET LOCAL U&"r\006fle" TO service_role;`,
    String.raw`RESET U&"r\006fle";`,
  ]){
    assert.throws(()=>checkedMigrationBody('BEGIN;\n'+body+'\nCOMMIT;'),
      e=>e.code==='UNSAFE_MIGRATION_SESSION_CONTROL',body);
  }
});
test('ordinary settings and opaque function/string bodies remain accepted',()=>{
  for(const body of [
    "SET LOCAL statement_timeout TO '5s';", "SET LOCAL lock_timeout='3s';", 'RESET statement_timeout;',
    `SELECT 'SET LOCAL "role" TO service_role;';`,
    `DO $$ BEGIN PERFORM 'RESET "session_authorization";'; END $$;`,
  ])assert.doesNotThrow(()=>checkedMigrationBody('BEGIN;\n'+body+'\nCOMMIT;'));
});
test('all 18 legacy differences have an exact reproducible serialization cause',()=>{
  const baseline=loadMigrationLedger().slice(0,23);
  const reasons=baseline.map(e=>{
    const matches=explainLegacyHistory(e);assert.equal(matches.length,1);
    assert.equal(historyHash(matches[0].values),e.sharedHistorySha256);
    return matches[0];
  });
  assert.equal(reasons.filter(r=>r.lineEndings==='CRLF'&&r.storage==='whole-file').length,11);
  assert.equal(reasons.filter(r=>r.lineEndings==='CRLF'&&r.storage==='split-trim-no-terminator').length,7);
  assert.equal(reasons.filter(r=>r.lineEndings==='LF').length,5);
});

test('the reviewed plan pins 42..44, complete ledger metadata and immutable SQL',()=>{
  const loaded=loadIncrementalPlan(planPath);
  assert.equal(loaded.plan.baselineCount,41);assert.equal(loaded.plan.endCount,44);
  assert.deepEqual(loaded.plan.steps.map(s=>s.version),['20261213000000','20261214000000','20261215000000']);
  assert.throws(()=>{loaded.ledger[41].sql='SELECT 1';});
  const dir=mkdtempSync(join(tmpdir(),'imahima-incremental-plan-')),path=join(dir,'plan.json');
  try{
    const original=JSON.parse(readFileSync(planPath,'utf8'));
    for(const change of [p=>p.ledgerSha256='0'.repeat(64),p=>p.baselineCount=40,p=>p.steps[0].version='20261001000000']){
      const plan=structuredClone(original);change(plan);writeFileSync(path,JSON.stringify(plan));
      assert.throws(()=>loadIncrementalPlan(path));
    }
  }finally{try{unlinkSync(path);}finally{rmdirSync(dir);}}
});

test('CLI refuses wrong targets, transaction poolers, implicit scopes and TLS overrides before connecting',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'imahima-incremental-target-')),path=join(dir,'target.json');
  const ref='abcdefghijklmnopqrst';
  const target={projectRef:ref,systemIdentifier:'1234567890123456789',database:{host:`db.${ref}.supabase.co`,port:5432,user:'postgres',database:'postgres',caFile:'unused'}};
  const env={IMAHIMA_PROVISION_DB_PASSWORD:'synthetic-only'};
  try{
    writeFileSync(path,JSON.stringify(target));
    const args=['preflight','--target',path,'--project-ref',ref,'--plan',planPath];
    await assert.rejects(main(args,{...env,NODE_TLS_REJECT_UNAUTHORIZED:'0'}),e=>e.code==='TLS_OVERRIDE_FORBIDDEN');
    await assert.rejects(main(args,{...env,PGOPTIONS:'-c role=other'}),e=>e.code==='PGOPTIONS_FORBIDDEN');
    await assert.rejects(main(['preflight','--target',path,'--project-ref',ref]),e=>e.code==='EXPLICIT_TARGET_AND_PLAN_REQUIRED');
    for(const database of [{...target.database,port:6543},{...target.database,host:'127.0.0.1'},{...target.database,user:'supabase_admin'}]){
      writeFileSync(path,JSON.stringify({...target,database}));await assert.rejects(main(args,env));
    }
    writeFileSync(path,JSON.stringify(target));
    await assert.rejects(main(['preflight','--target',path,'--project-ref','bbbbbbbbbbbbbbbbbbbb','--plan',planPath],env),e=>e.code==='PROJECT_REF_MISMATCH');
  }finally{unlinkSync(path);rmdirSync(dir);}
  const secret='SECRET_PASSWORD_SQL_TOKEN';
  assert.ok(!JSON.stringify(safeFailure(Object.assign(new Error(secret),{code:'P0001',detail:secret,query:secret}))).includes(secret));
});
