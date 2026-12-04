import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { loadMigrationLedger } from './ledger.mjs';
import { applyRecorded, inTransaction } from '../../verification/issue35/sql-transactions.mjs';

export const developmentRef = 'wkghgmjennvlcrnuthtd';
export const lockKey = [1768776040, 41001];
const catalogSql = readFileSync(new URL('./provision-catalog.sql', import.meta.url), 'utf8');
const hash = value => createHash('sha256').update(value).digest('hex');
const quote = value => '"' + value.replaceAll('"', '""') + '"';
const schemas = ['group_mvp_private','chat_private','chat_push_private','push_private','signup_private','profile_private'];
const modes = ['preflight','apply','audit','activate-cron'];

export class ProvisionRefusal extends Error {
  constructor(code) { super(code); this.code = code; }
}
export function requireCondition(condition, code) {
  if (!condition) throw new ProvisionRefusal(code);
}
export function requireSafePgOptions(env=process.env) {
  // pg falls back to process.env even when a caller supplies an empty option.
  requireCondition([env,process.env].every(source=>!source.PGOPTIONS), 'PGOPTIONS_FORBIDDEN');
}
export function safeFailure(error) {
  if (error instanceof ProvisionRefusal) return { status:'refused', code:error.code };
  return { status:'failed', code:'DATABASE_OR_EXECUTION_FAILURE',
    ...(typeof error?.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code) ? { sqlstate:error.code } : {}) };
}

// Validate BEFORE opening a socket. No dotenv, PG* fallback, URL query options,
// localhost mode, arbitrary TLS options, or CLI-provided SQL are accepted.
export function validateHostedTarget(target, projectRef) {
  requireCondition(/^[a-z]{20}$/.test(projectRef ?? '') && projectRef !== developmentRef, 'FORBIDDEN_PROJECT_REF');
  requireCondition(target?.projectRef === projectRef, 'PROJECT_REF_MISMATCH');
  requireCondition(typeof target.systemIdentifier==='string' && /^\d{16,22}$/.test(target.systemIdentifier),
    'EXPECTED_SYSTEM_IDENTIFIER_REQUIRED');
  const db = target.database;
  requireCondition(db && db.port === 5432 && db.database === 'postgres', 'DIRECT_OR_SESSION_CONNECTION_REQUIRED');
  if (db.host === `db.${projectRef}.supabase.co`) {
    requireCondition(db.user === 'postgres', 'DATABASE_USER_MISMATCH');
  } else {
    requireCondition(/^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(db.host ?? '') &&
      db.user === `postgres.${projectRef}`, 'DATABASE_ENDPOINT_MISMATCH');
  }
  requireCondition(typeof db.caFile === 'string' && db.caFile.length>0, 'DATABASE_CA_REQUIRED');
  return { projectRef, systemIdentifier:target.systemIdentifier,
    database:{ host:db.host, port:5432, user:db.user, database:'postgres', caFile:db.caFile } };
}

export async function identity(client, target) {
  const { rows:[row] } = await client.query(`SELECT current_user AS role,session_user AS session_role,
    current_database() AS db,current_setting('server_version_num')::integer AS version,
    pg_is_in_recovery() AS replica,system_identifier::text AS system_id FROM pg_control_system()`);
  requireCondition(row.role === 'postgres' && row.session_role === 'postgres' && row.db === 'postgres' &&
    row.version >= 170000 && row.version < 180000 && !row.replica, 'DATABASE_IDENTITY_OR_VERSION_MISMATCH');
  requireCondition(row.system_id === target.systemIdentifier, 'SYSTEM_IDENTIFIER_MISMATCH');
}

export async function fingerprint(client, {excludeRoleNames=[],excludeMembershipOids=[]}={}) {
  // Keep the original fingerprint bytes/checkpoints. The 41 migrations create
  // no custom rewrite rules: reject them independently, including disabled rules.
  const {rows:[{unexpected}]} = await client.query(`SELECT EXISTS(
    SELECT 1 FROM pg_catalog.pg_rewrite w
    JOIN pg_catalog.pg_class c ON c.oid=w.ev_class
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE (n.nspname IN ('public','supabase_migrations','imahima_provisioning') OR right(n.nspname,8)='_private')
      AND NOT (c.relkind IN ('v','m') AND w.rulename='_RETURN' AND w.ev_type='1'
        AND w.is_instead AND w.ev_enabled='O')) AS unexpected`);
  requireCondition(!unexpected, 'UNEXPECTED_REWRITE_RULE');
  // Only the dedicated-LOGIN follow-up supplies exclusions, after verifying
  // exact new role attributes and membership edges. Bootstrap calls exclude none.
  const normalizedSql = `SELECT coalesce(jsonb_agg(e ORDER BY e->>0,(e->1)::text),'[]'::jsonb)::text AS catalog
    FROM (${catalogSql.replace(/;\s*$/, '')}) original,
      LATERAL jsonb_array_elements(original.catalog::jsonb) e
    WHERE NOT ((e->>0='role' AND e->1->>0=ANY($1::text[])) OR
      (e->>0='membership' AND ((e->1->>'roleid')=ANY($2::text[]) OR (e->1->>'member')=ANY($2::text[]))))`;
  const { rows:[{catalog}] } = excludeRoleNames.length || excludeMembershipOids.length
    ? await client.query(normalizedSql,[excludeRoleNames,excludeMembershipOids])
    : await client.query(catalogSql);
  const present = (await client.query("SELECT to_regclass('cron.job') IS NOT NULL AS present")).rows[0].present;
  const cron = present ? (await client.query('SELECT jobname,database,username,schedule,active,command FROM cron.job ORDER BY jobid')).rows : [];
  return hash(catalog + JSON.stringify(cron));
}

async function emptyData(client) {
  const tables = (await client.query(`SELECT n.nspname AS schema,c.relname AS name
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind IN ('r','p') AND (n.nspname='public' OR n.nspname=ANY($1::text[]))`, [schemas])).rows;
  for (const table of [{schema:'auth',name:'users'}, ...tables]) {
    const { rows:[{occupied}] } = await client.query(`SELECT EXISTS(SELECT 1 FROM ${quote(table.schema)}.${quote(table.name)} LIMIT 1) AS occupied`);
    requireCondition(!occupied, 'BOOTSTRAP_DATA_NOT_EMPTY');
  }
}

async function readState(client, target, migrations, ledgerHash) {
  const exists = (await client.query(`SELECT to_regclass('supabase_migrations.schema_migrations') AS history,
    to_regnamespace('imahima_provisioning') AS state_schema,to_regclass('imahima_provisioning.state') AS state_table`)).rows[0];
  if (exists.history) {
    const shape = (await client.query(`SELECT c.relkind='r' AND NOT c.relrowsecurity
      AND c.relowner='postgres'::regrole
      AND NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal)
      AND NOT EXISTS(SELECT 1 FROM pg_rewrite WHERE ev_class=c.oid)
      AND (SELECT count(*)=3 FROM pg_attribute a WHERE a.attrelid=c.oid AND NOT a.attisdropped
        AND ((a.attname IN ('version','name') AND a.atttypid='text'::regtype)
          OR (a.attname='statements' AND a.atttypid='text[]'::regtype)))
      AND EXISTS(SELECT 1 FROM pg_constraint k JOIN pg_attribute a ON a.attrelid=k.conrelid
        AND a.attname='version' WHERE k.conrelid=c.oid AND k.contype='p' AND k.conkey=ARRAY[a.attnum]) AS valid
      FROM pg_class c WHERE c.oid='supabase_migrations.schema_migrations'::regclass`)).rows[0];
    requireCondition(shape?.valid, 'HISTORY_TABLE_SHAPE_OR_OWNER_MISMATCH');
  }
  const history = exists.history ? (await client.query('SELECT version,name,statements FROM supabase_migrations.schema_migrations')).rows : [];
  requireCondition(history.length <= migrations.length, 'UNKNOWN_OR_DUPLICATE_HISTORY');
  const byVersion = new Map(history.map(row => [row.version,row]));
  requireCondition(byVersion.size === history.length, 'UNKNOWN_OR_DUPLICATE_HISTORY');
  for (const entry of migrations.slice(0,history.length)) {
    const row = byVersion.get(entry.version);
    requireCondition(row?.name === entry.name && Array.isArray(row.statements) && row.statements.length === 1 &&
      row.statements[0] === entry.sql, 'HISTORY_NOT_EXACT_LEDGER_PREFIX');
  }
  if (!exists.state_table) {
    requireCondition(!exists.state_schema && history.length === 0, 'UNOWNED_OR_PARTIAL_BOOTSTRAP');
    const collisions = (await client.query(`SELECT
      EXISTS(SELECT 1 FROM pg_namespace WHERE nspname=ANY($1::text[]) OR right(nspname,8)='_private') OR
      EXISTS(SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace) OR
      EXISTS(SELECT 1 FROM pg_proc WHERE pronamespace='public'::regnamespace) OR
      EXISTS(SELECT 1 FROM pg_type WHERE typnamespace='public'::regnamespace) OR
      EXISTS(SELECT 1 FROM pg_roles WHERE rolname LIKE 'imahima%') AS present`, [schemas])).rows[0].present;
    requireCondition(!collisions, 'APPLICATION_OBJECT_COLLISION');
    if ((await client.query("SELECT to_regclass('cron.job') AS present")).rows[0].present) {
      requireCondition((await client.query('SELECT count(*)::integer AS count FROM cron.job')).rows[0].count===0,
        'BOOTSTRAP_CRON_COLLISION');
    }
    return {count:0, initialized:false};
  }
  const rows = (await client.query('SELECT * FROM imahima_provisioning.state')).rows;
  requireCondition(rows.length === 1 && rows[0].project_ref === target.projectRef &&
    rows[0].system_identifier === target.systemIdentifier && rows[0].ledger_hash === ledgerHash &&
    rows[0].applied_count === history.length, 'BOOTSTRAP_CHECKPOINT_MISMATCH');
  requireCondition(rows[0].catalog_hash === await fingerprint(client), 'CATALOG_CHANGED_SINCE_CHECKPOINT');
  return {count:history.length, initialized:true};
}

async function prerequisites(client) {
  const {rows:[row]} = await client.query(`SELECT
    to_regclass('auth.users') IS NOT NULL AND to_regclass('auth.sessions') IS NOT NULL AND
      to_regprocedure('auth.uid()') IS NOT NULL AS auth_ready,
    EXISTS(SELECT 1 FROM pg_available_extensions WHERE name='pg_cron') AS cron_available,
    EXISTS(SELECT 1 FROM pg_publication WHERE pubname='supabase_realtime' AND pubinsert AND NOT puballtables) AS realtime_ready,
    EXISTS(SELECT 1 FROM pg_publication WHERE puballtables) OR
      EXISTS(SELECT 1 FROM pg_publication_namespace) AS broad_publication,
    (SELECT count(*)=3 FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')) AS roles_ready,
    (SELECT rolcreaterole FROM pg_roles WHERE rolname=current_user) AS can_create_role`);
  requireCondition(row.auth_ready && row.cron_available && row.realtime_ready &&
    !row.broad_publication && row.roles_ready && row.can_create_role, 'SUPABASE_PREREQUISITES_NOT_MET');
}

async function initialize(client, target, ledgerHash) {
  await inTransaction(client, async () => {
    await client.query(`CREATE SCHEMA IF NOT EXISTS supabase_migrations;
      CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations(version text PRIMARY KEY,name text,statements text[]);
      CREATE SCHEMA imahima_provisioning;
      REVOKE ALL ON SCHEMA imahima_provisioning FROM PUBLIC,anon,authenticated,service_role;
      CREATE TABLE imahima_provisioning.state(
        id boolean PRIMARY KEY CHECK(id),project_ref text NOT NULL,system_identifier text NOT NULL,
        ledger_hash text NOT NULL,applied_count integer NOT NULL,catalog_hash text NOT NULL);
      REVOKE ALL ON imahima_provisioning.state FROM PUBLIC,anon,authenticated,service_role;
      REVOKE ALL ON SCHEMA supabase_migrations FROM PUBLIC,anon,authenticated,service_role;
      REVOKE ALL ON supabase_migrations.schema_migrations FROM PUBLIC,anon,authenticated,service_role;`);
    await client.query(`INSERT INTO imahima_provisioning.state VALUES(true,$1,$2,$3,0,$4)`,
      [target.projectRef,target.systemIdentifier,ledgerHash,await fingerprint(client)]);
  });
}

async function checkpoint(client, count) {
  await client.query('UPDATE imahima_provisioning.state SET applied_count=$1,catalog_hash=$2 WHERE id',
    [count,await fingerprint(client)]);
}

async function auditCatalog(client) {
  const tables = ['profiles','users','rooms','room_members','user_device_tokens','group_mvp_rate_limits',
    'messages','room_message_events','free_end_notification_claims','member_free_events','member_free_notifications','chat_message_notifications'];
  const {rows:[{valid}]} = await client.query(`SELECT count(*)=12 AND bool_and(c.relrowsecurity AND
    NOT c.relforcerowsecurity AND c.relowner='postgres'::regrole) AS valid
    FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind='r' AND c.relname=ANY($1::text[])`, [tables]);
  requireCondition(valid, 'AUDIT_TABLE_RLS_OWNER');
  const clients = (await client.query(`SELECT c.relname,a.attname,r.rolname,
    has_column_privilege(r.oid,c.oid,a.attnum,'SELECT') AS read,
    has_column_privilege(r.oid,c.oid,a.attnum,'INSERT') AS ins,
    has_column_privilege(r.oid,c.oid,a.attnum,'UPDATE') AS upd
    FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
      CROSS JOIN pg_roles r WHERE c.relnamespace='public'::regnamespace AND c.relkind='r'
      AND r.rolname IN ('anon','authenticated')`)).rows;
  for (const row of clients) {
    const authenticated = row.rolname === 'authenticated';
    const readable = authenticated && ((row.relname==='profiles' &&
      ['id','username','is_free','created_at','coment','avatar_url','free_until'].includes(row.attname)) || row.relname==='room_message_events');
    const editable = authenticated && row.relname==='profiles' && ['username','coment','avatar_url'].includes(row.attname);
    requireCondition(row.read===readable && row.upd===editable && !row.ins, 'AUDIT_CLIENT_COLUMN_PRIVILEGES');
  }
  const {rows:[{unsafe}]} = await client.query(`SELECT EXISTS(
    SELECT 1 FROM pg_class c CROSS JOIN pg_roles r WHERE c.relnamespace='public'::regnamespace
      AND c.relkind='r' AND r.rolname IN ('anon','authenticated') AND
      (has_table_privilege(r.oid,c.oid,'DELETE') OR has_table_privilege(r.oid,c.oid,'TRUNCATE'))
    UNION ALL
    SELECT 1 FROM pg_proc p CROSS JOIN pg_roles r WHERE p.pronamespace='public'::regnamespace
      AND r.rolname IN ('anon','authenticated') AND has_function_privilege(r.oid,p.oid,'EXECUTE')) AS unsafe`);
  requireCondition(!unsafe, 'AUDIT_CLIENT_TABLE_OR_RPC_PRIVILEGES');
  const {rows:publication} = await client.query('SELECT pubname,schemaname,tablename FROM pg_publication_tables');
  requireCondition(publication.length===1 && publication[0].pubname==='supabase_realtime' &&
    publication[0].schemaname==='public' && publication[0].tablename==='room_message_events', 'AUDIT_REALTIME');
  const {rows:triggers} = await client.query(`SELECT t.tgname,t.tgenabled FROM pg_trigger t
    WHERE NOT t.tgisinternal AND t.tgname IN ('on_auth_user_created','validate_profile_username',
      'chat_message_immutable','chat_event_append_only','group_mvp_archive_after_membership_delete','group_mvp_archive_after_membership_update')`);
  requireCondition(triggers.length===6 && triggers.every(t=>t.tgenabled==='O'), 'AUDIT_REQUIRED_TRIGGERS');
  const {rows:jobs} = await client.query('SELECT jobname,database,username,schedule,active,command FROM cron.job');
  requireCondition(jobs.length===1 && jobs[0].jobname==='auto-expire-free-status' && jobs[0].database==='postgres' &&
    jobs[0].username==='postgres' && jobs[0].schedule==='* * * * *' &&
    jobs[0].command.trim()==='SELECT public.auto_expire_free_status();', 'AUDIT_CRON');
  const {rows:[{count}]} = await client.query(`SELECT count(*)::integer AS count FROM pg_roles
    WHERE rolname LIKE 'imahima%' AND rolcanlogin`);
  requireCondition(count===0, 'AUDIT_UNEXPECTED_DEDICATED_LOGIN');
  return {tables:12, publicationTables:1, requiredTriggers:6, cronActive:jobs[0].active,
    definitionFingerprint:'checkpoint-match', data:'empty', dedicatedLogins:'deferred',
    defaultPrivileges:'platform-defaults-not-hardened'};
}

// Transport-independent engine for the owned isolated stack and Hosted CLI.
// Caller owns the session. The CLI has no local/test override for its target gate.
export async function runProvisioning(client, {mode,target,resume=false,onProgress=()=>{}}) {
  requireCondition(modes.includes(mode), 'INVALID_MODE');
  requireCondition(/^[a-z]{20}$/.test(target?.projectRef ?? '') && target.projectRef!==developmentRef,
    'FORBIDDEN_PROJECT_REF');
  // This reviewed bootstrap remains pinned to its original 41 migrations.
  // Feature migrations require a separately reviewed rollout, never automatic apply.
  const migrations = loadMigrationLedger().slice(0,41);
  requireCondition(migrations.length===41 && migrations.at(-1).version==='20261212000000', 'EXPECTED_41_MIGRATIONS');
  const ledgerHash = hash(JSON.stringify(migrations.map(m=>[m.version,m.name,m.sourceSha256,m.dependsOn])));
  await identity(client,target);
  const locked = (await client.query('SELECT pg_try_advisory_lock($1,$2) AS locked',lockKey)).rows[0].locked;
  requireCondition(locked, 'CONCURRENT_RUNNER');
  try {
    await client.query("SELECT set_config('lock_timeout','5s',false),set_config('statement_timeout','60s',false),set_config('search_path','pg_catalog',false)");
    let state;
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    try {
      await prerequisites(client);
      await emptyData(client);
      state = await readState(client,target,migrations,ledgerHash);
      if (mode==='audit' || mode==='activate-cron') {
        requireCondition(state.count===41, 'AUDIT_REQUIRES_COMPLETE_BOOTSTRAP');
        const audit = await auditCatalog(client);
        if (mode==='audit') return {status:'passed',mode,projectRef:target.projectRef,applied:41,audit};
      }
    } finally { await client.query('ROLLBACK'); }
    if (mode==='preflight') return {status:'ready',mode,projectRef:target.projectRef,applied:state.count,pending:41-state.count};
    if (mode==='activate-cron') {
      await inTransaction(client,async()=>{
        await client.query("SELECT cron.alter_job(job_id:=jobid,active:=true) FROM cron.job WHERE jobname='auto-expire-free-status'");
        await checkpoint(client,41);
      });
      return {status:'passed',mode,projectRef:target.projectRef,applied:41,cronActive:true};
    }
    if (state.count===41) {
      const {rows:[{active}]}=await client.query("SELECT active FROM cron.job WHERE jobname='auto-expire-free-status'");
      requireCondition(!active, 'APPLY_CRON_ALREADY_ACTIVE_USE_AUDIT');
    }
    requireCondition(!state.initialized || resume, 'EXPLICIT_RESUME_REQUIRED');
    if (!state.initialized) await initialize(client,target,ledgerHash);
    for (let i=state.count;i<migrations.length;i++) {
      const entry=migrations[i];
      // Recheck checkpoint and emptiness before each transaction. No automatic retry.
      await readState(client,target,migrations,ledgerHash);
      await emptyData(client);
      await applyRecorded(client,{...entry,classification:i===20?[]:undefined,
        beforeRecord:async()=>{
          if(i===8) await client.query("SELECT cron.alter_job(job_id:=jobid,active:=false) FROM cron.job WHERE jobname='auto-expire-free-status'");
          await checkpoint(client,i+1);
        },onCommitted:()=>onProgress({applied:i+1,version:entry.version})});
    }
    const cronActive=(await client.query("SELECT active FROM cron.job WHERE jobname='auto-expire-free-status'")).rows[0].active;
    return {status:'applied',mode,projectRef:target.projectRef,applied:41,cronActive,next:'audit'};
  } finally {
    // A lost connection/COMMIT reply never triggers replay. Session loss releases lock.
    try { await client.query('SELECT pg_advisory_unlock($1,$2)',lockKey); } catch { /* caller closes session */ }
  }
}
