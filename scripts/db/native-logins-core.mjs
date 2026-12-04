import { createHash,createHmac,pbkdf2Sync,randomBytes } from 'node:crypto';
import { loadMigrationLedger } from './ledger.mjs';
import { identity,fingerprint,lockKey,requireCondition,runProvisioning,validateHostedTarget } from './provision-core.mjs';
import { inTransaction } from '../../verification/issue35/sql-transactions.mjs';

export const productionRef='ogfsjaisbhyeogsubtdr';
export const productionSystemIdentifier='7709921036448056681';
export const loginPairs=Object.freeze([
  Object.freeze({login:'imahima_device_api_login',verifier:'imahima_device_verifier',passwordKey:'devicePassword'}),
  Object.freeze({login:'imahima_logout_recovery_api_login',verifier:'imahima_logout_recovery_verifier',passwordKey:'recoveryPassword'}),
]);
const names=loginPairs.map(pair=>pair.login);
const digest=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
// Independent contract for the final 41-migration schema, never derived from
// the inspected role's grants. Include signatures so missing/extra overloads fail.
const expectedExecute={
  imahima_device_verifier:[
    'push_private.open_device_generation(uuid,uuid,uuid,bigint,bytea)',
    'push_private.register_device_v2(uuid,uuid,uuid,bigint,uuid,bigint,bytea,text,text,text)',
    'push_private.fence_device_registration(uuid,uuid,uuid,bigint,uuid,bigint,bytea)',
    'push_private.get_device_operation(uuid,uuid,uuid,bigint,uuid,bigint,bytea)',
    'push_private.lock_device_verification_key(uuid)',
    'push_private.issue_device_enrollment(bytea,uuid,uuid,uuid,bytea)',
    'push_private.finish_device_enrollment(bytea,uuid,uuid,uuid,bytea)',
    'push_private.issue_bounded_device_challenge(uuid,bigint,text,bytea)',
    'push_private.auth_session_present(uuid,uuid)',
    'push_private.confirm_auth_revocation(uuid,uuid,bigint,uuid,bigint,bytea)',
    'push_private.begin_device_logout(uuid,uuid,uuid,bigint,uuid,bigint,bytea)',
    'push_private.lookup_device_generation(uuid,uuid,uuid,bigint,bytea)',
    'push_private.begin_device_session_logout(uuid,uuid,uuid,uuid,bigint,bytea)',
    'push_private.extend_free_for_live_notification_session(uuid,uuid,uuid)',
  ],
  imahima_logout_recovery_verifier:[
    'push_private.lock_device_verification_key(uuid)',
    'push_private.issue_logout_recovery_challenge(uuid,bigint,text,uuid,bytea)',
    'push_private.apply_logout_recovery(uuid,bigint,text,uuid,bytea)',
    'push_private.issue_scoped_logout_recovery_challenge(uuid,bigint,text,uuid,bytea,bytea)',
    'push_private.apply_scoped_logout_recovery(uuid,bigint,text,uuid,bytea,bytea)',
  ],
};

export function validateNativeTarget(config,ref) {
  const target=validateHostedTarget(config,ref);
  requireCondition(ref===productionRef && target.systemIdentifier===productionSystemIdentifier,'NATIVE_PRODUCTION_TARGET_MISMATCH');
  requireCondition(target.database.host.endsWith('.pooler.supabase.com'),'NATIVE_SESSION_POOLER_REQUIRED');
  return target;
}
export function validateSecrets(secrets) {
  for(const key of ['devicePassword','recoveryPassword','challengeSecret'])
    requireCondition(typeof secrets?.[key]==='string' && /^[a-f0-9]{64}$/.test(secrets[key]),'NATIVE_SECRETS_FORMAT');
  requireCondition(new Set(['devicePassword','recoveryPassword','challengeSecret'].map(key=>secrets[key])).size===3,'NATIVE_SECRETS_MUST_DIFFER');
  return secrets;
}
export function generateSecrets() {
  return {devicePassword:randomBytes(32).toString('hex'),recoveryPassword:randomBytes(32).toString('hex'),challengeSecret:randomBytes(32).toString('hex')};
}
// Send only a SCRAM verifier, not the plaintext password, in role DDL.
// This verifier is still sensitive; never print SQL/errors or save SQL traces.
function scram(password) {
  const salt=randomBytes(16),iterations=4096;
  const salted=pbkdf2Sync(password,salt,iterations,32,'sha256');
  const clientKey=createHmac('sha256',salted).update('Client Key').digest();
  const storedKey=createHash('sha256').update(clientKey).digest('base64');
  const serverKey=createHmac('sha256',salted).update('Server Key').digest('base64');
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey}:${serverKey}`;
}

async function verifyHistory(client,target) {
  // Preserve the reviewed 41-migration bootstrap/native-login contract.
  const ledger=loadMigrationLedger().slice(0,41);
  requireCondition(ledger.length===41 && ledger.at(-1).version==='20261212000000','NATIVE_EXPECTED_41');
  const history=(await client.query('SELECT version,name,statements FROM supabase_migrations.schema_migrations ORDER BY version')).rows;
  const byVersion=new Map(history.map(row=>[row.version,row]));
  requireCondition(history.length===41 && byVersion.size===41 && ledger.every(entry=>{
    const row=byVersion.get(entry.version);
    return row?.name===entry.name && row.statements?.length===1 && row.statements[0]===entry.sql;
  }),'NATIVE_HISTORY_MISMATCH');
  const checkpoints=(await client.query('SELECT * FROM imahima_provisioning.state')).rows;
  requireCondition(checkpoints.length===1 && checkpoints[0].project_ref===target.projectRef &&
    checkpoints[0].system_identifier===target.systemIdentifier && checkpoints[0].applied_count===41 &&
    checkpoints[0].ledger_hash===digest(ledger.map(m=>[m.version,m.name,m.sourceSha256,m.dependsOn])),
    'NATIVE_BOOTSTRAP_CHECKPOINT_MISMATCH');
  return {historyDigest:digest(history),checkpointDigest:digest(checkpoints),baseFingerprint:checkpoints[0].catalog_hash};
}

async function roleState(client) {
  const roles=(await client.query(`SELECT oid::text,rolname,rolcanlogin,rolsuper,rolinherit,rolcreaterole,
    rolcreatedb,rolreplication,rolbypassrls,rolvaliduntil FROM pg_roles WHERE rolname=ANY($1::text[])`,
    [[...names,...loginPairs.map(p=>p.verifier)]] )).rows;
  return roles;
}

async function verifyRoles(client) {
  const roles=await roleState(client);
  requireCondition(roles.length===4,'NATIVE_ROLES_MISSING');
  for(const pair of loginPairs) {
    for(const [name,login] of [[pair.login,true],[pair.verifier,false]]) {
      const role=roles.find(r=>r.rolname===name);
      requireCondition(role && role.rolcanlogin===login && !role.rolsuper && !role.rolinherit &&
        !role.rolcreaterole && !role.rolcreatedb && !role.rolreplication && !role.rolbypassrls &&
        (!login || role.rolvaliduntil===null),'NATIVE_ROLE_ATTRIBUTES');
    }
  }
  const ids=roles.filter(r=>names.includes(r.rolname)).map(r=>r.oid);
  const edges=(await client.query(`SELECT parent.rolname AS parent,member.rolname AS member,
    m.admin_option,m.inherit_option,m.set_option FROM pg_auth_members m
    JOIN pg_roles parent ON parent.oid=m.roleid JOIN pg_roles member ON member.oid=m.member
    WHERE m.roleid=ANY($1::oid[]) OR m.member=ANY($1::oid[])
      OR member.rolname=ANY($2::text[])`,[ids,loginPairs.map(p=>p.verifier)])).rows;
  for(const edge of edges) {
    const expected=loginPairs.find(p=>p.login===edge.member && p.verifier===edge.parent);
    // PG17 may retain an administrative edge for the creator. It must not
    // confer SET/INHERIT; no other principal may switch into a new LOGIN.
    const creator=edge.member==='postgres' && names.includes(edge.parent) &&
      edge.admin_option && !edge.inherit_option && !edge.set_option;
    requireCondition(creator || (expected && !edge.admin_option && !edge.inherit_option && edge.set_option),
      'NATIVE_ROLE_MEMBERSHIP');
  }
  requireCondition(loginPairs.every(p=>edges.some(e=>e.member===p.login && e.parent===p.verifier)),
    'NATIVE_ROLE_MEMBERSHIP');
  const configs=(await client.query('SELECT 1 FROM pg_db_role_setting WHERE setrole=ANY($1::oid[])',[ids])).rows;
  requireCondition(configs.length===0,'NATIVE_UNEXPECTED_ROLE_SETTINGS');
  return ids;
}

async function snapshot(client,target,ids=[]) {
  const history=await verifyHistory(client,target);
  const fp=await fingerprint(client,{excludeRoleNames:ids.length?names:[],excludeMembershipOids:ids});
  requireCondition(fp===history.baseFingerprint,'NATIVE_EXISTING_CATALOG_CHANGED');
  const acl=(await client.query(`SELECT d.datdba::text AS owner,a.grantor::text,a.grantee::text,
    a.privilege_type,a.is_grantable FROM pg_database d,
    LATERAL aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a
    WHERE d.datname=current_database() ORDER BY a.grantor,a.grantee,a.privilege_type`)).rows;
  const existingAcl=acl.filter(row=>{
    if(!ids.includes(row.grantee)) return true;
    requireCondition(row.privilege_type==='CONNECT' && !row.is_grantable,'NATIVE_DATABASE_GRANTS');
    return false;
  });
  const settings=(await client.query('SELECT * FROM pg_db_role_setting ORDER BY setdatabase,setrole')).rows;
  return {format:1,projectRef:target.projectRef,systemIdentifier:target.systemIdentifier,...history,
    databaseDigest:digest(existingAcl),settingsDigest:digest(settings)};
}

function compareReceipt(actual,receipt) {
  requireCondition(receipt && digest(actual)===digest(receipt),'NATIVE_RECEIPT_OR_BASELINE_MISMATCH');
}

// All entry points use the same bootstrap lock, but never update its checkpoint.
async function guarded(client,target,operation) {
  requireCondition(target?.projectRef===productionRef,'NATIVE_PRODUCTION_TARGET_MISMATCH');
  await identity(client,target);
  const {rows:[{locked}]}=await client.query('SELECT pg_try_advisory_lock($1,$2) AS locked',lockKey);
  requireCondition(locked,'CONCURRENT_RUNNER');
  try {
    await client.query("SELECT set_config('search_path','pg_catalog',false),set_config('lock_timeout','5s',false),set_config('statement_timeout','30s',false)");
    return await operation();
  } finally { await client.query('SELECT pg_advisory_unlock($1,$2)',lockKey).catch(()=>{}); }
}

export async function nativePreflight(client,target) {
  return guarded(client,target,async()=>{
    await runProvisioning(client,{mode:'audit',target});
    return {status:'ready',mode:'preflight',projectRef:target.projectRef,receipt:await snapshot(client,target)};
  });
}

export async function createNativeLogins(client,{target,secrets,saveReceipt}) {
  validateSecrets(secrets);
  requireCondition(typeof saveReceipt==='function','NATIVE_RECEIPT_WRITER_REQUIRED');
  return guarded(client,target,async()=>{
    // Reentrant advisory lock: original audit proves all 41 and the old checkpoint.
    await runProvisioning(client,{mode:'audit',target});
    const before=await snapshot(client,target);
    await saveReceipt(before); // durable private local baseline BEFORE any DDL
    await inTransaction(client,async()=>{
      requireCondition((await roleState(client)).filter(r=>names.includes(r.rolname)).length===0,'NATIVE_LOGIN_COLLISION');
      await client.query("SET LOCAL createrole_self_grant=''");
      for(const pair of loginPairs) {
        // Names are fixed constants and verifier alphabet is generated internally.
        await client.query(`CREATE ROLE ${pair.login} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${scram(secrets[pair.passwordKey])}'`);
        await client.query(`GRANT ${pair.verifier} TO ${pair.login} WITH ADMIN FALSE,INHERIT FALSE,SET TRUE`);
        if(!(await client.query("SELECT has_database_privilege($1,current_database(),'CONNECT') AS allowed",[pair.login])).rows[0].allowed)
          await client.query(`GRANT CONNECT ON DATABASE postgres TO ${pair.login}`);
      }
      const ids=await verifyRoles(client);
      compareReceipt(await snapshot(client,target,ids),before);
    });
    return {status:'created',mode:'create',projectRef:target.projectRef,logins:2,
      bootstrapCheckpoint:'unchanged',existingCatalog:'unchanged',next:'verify'};
  });
}

export async function auditNativeLogins(client,{target,receipt}) {
  return guarded(client,target,async()=>{
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    try {
      const ids=await verifyRoles(client);
      compareReceipt(await snapshot(client,target,ids),receipt);
      return {status:'passed',mode:'audit',projectRef:target.projectRef,logins:2,
        bootstrapCheckpoint:'unchanged',existingCatalog:'unchanged',history:41};
    } finally { await client.query('ROLLBACK'); }
  });
}

export async function verifyLoginConnections({connectLogin}) {
  for(const pair of loginPairs) {
    const session=await connectLogin(pair);
    try {
      const client=session.client;
      requireCondition(client.connection?.stream?.encrypted===true && client.connection.stream.authorized===true,
        'NATIVE_TLS_NOT_VERIFIED');
      await client.query('BEGIN READ ONLY');
      try {
        const row=(await client.query('SELECT session_user::text AS login,current_user::text AS current')).rows[0];
        requireCondition(row.login===pair.login && row.current===pair.login,'NATIVE_SESSION_USER_MISMATCH');
        await verifyRoles(client);
        const {rows:[{unsafe}]}=await client.query(`SELECT EXISTS(
          SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE (n.nspname='public' OR right(n.nspname,8)='_private') AND c.relkind IN ('r','p') AND
          (has_any_column_privilege(session_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES') OR
            has_table_privilege(session_user,c.oid,'DELETE,TRUNCATE,TRIGGER,MAINTAIN'))
          UNION ALL SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
          WHERE (n.nspname='public' OR right(n.nspname,8)='_private') AND has_function_privilege(session_user,p.oid,'EXECUTE')
          UNION ALL SELECT 1 FROM pg_namespace n WHERE
            (n.nspname='public' OR right(n.nspname,8)='_private') AND has_schema_privilege(session_user,n.oid,'CREATE')) AS unsafe`);
        requireCondition(!unsafe,'NATIVE_DIRECT_PRIVILEGES');
        for(const forbidden of ['postgres','service_role',...loginPairs.filter(p=>p.login!==pair.login).map(p=>p.verifier)]) {
          await client.query('SAVEPOINT role_denial');
          let denied=false;
          try { await client.query(`SET LOCAL ROLE ${forbidden}`); }
          catch(error) { denied=error.code==='42501'; }
          finally { await client.query('ROLLBACK TO SAVEPOINT role_denial'); await client.query('RELEASE SAVEPOINT role_denial'); }
          requireCondition(denied,'NATIVE_UNEXPECTED_ROLE_SWITCH');
        }
        await client.query(`SET LOCAL ROLE ${pair.verifier}`);
        const {rows:[{role}]}=await client.query('SELECT current_user::text AS role');
        requireCondition(role===pair.verifier,'NATIVE_SET_ROLE_FAILED');
        const {rows:[{usage}]}=await client.query("SELECT has_schema_privilege(current_user,'push_private','USAGE') AS usage");
        requireCondition(usage,'NATIVE_VERIFIER_SCHEMA_USAGE');
        const functions=(await client.query(`SELECT n.nspname||'.'||p.proname||'('||
          replace(pg_catalog.oidvectortypes(p.proargtypes),' ','')||')' AS signature
          FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
          WHERE (n.nspname='public' OR right(n.nspname,8)='_private')
            AND has_function_privilege(current_user,p.oid,'EXECUTE')`)).rows;
        const actual=new Set(functions.map(f=>f.signature));
        const expected=expectedExecute[pair.verifier];
        requireCondition(actual.size===expected.length && expected.every(signature=>actual.has(signature)),
          'NATIVE_VERIFIER_EXECUTE');
      } finally { await client.query('ROLLBACK'); }
    } finally { await session.close(); }
  }
  return {status:'passed',mode:'verify',logins:2,tls:'certificate-and-hostname-verified',directPrivileges:'denied',setRole:'passed'};
}
