import {readFileSync} from 'node:fs';
import {loadMigrationLedger} from './ledger.mjs';
import {identity, lockKey, requireCondition as require, validateHostedTarget} from './provision-core.mjs';
import {sha256, explainLegacyHistory} from './history-format.mjs';
import {transactionBody, statements} from '../../verification/issue35/sql-transactions.mjs';

const digest = entries => sha256(JSON.stringify(entries.map(({sql, ...metadata}) => metadata)));
const identifier = /^[a-z][a-z0-9_]*$/;
const hex = /^[a-f0-9]{64}$/;

export function checkedMigrationBody(sql) {
  const body = transactionBody(sql);
  for (const part of statements(body)) {
    // The shared lexer masks quoted names (including U& identifiers) as LITERAL.
    // Reject opaque SET/RESET targets; ordinary unquoted settings stay supported.
    require(!/^(ABORT|DISCARD)\b/.test(part.tokens) &&
      !/^(?:SET(?:\s+(?:LOCAL|SESSION))?|RESET)\s+(?:U&\s*)?LITERAL\b/.test(part.tokens) &&
      !/^SET\s+(?:(?:LOCAL|SESSION)\s+)?(?:ROLE|SESSION(?:\s+|_)AUTHORIZATION)\b/.test(part.tokens) &&
      !/^RESET\s+(?:ROLE|SESSION(?:\s+|_)AUTHORIZATION|ALL)\b/.test(part.tokens), 'UNSAFE_MIGRATION_SESSION_CONTROL');
  }
  return body;
}

export function loadIncrementalPlan(path, ledgerOptions) {
  const plan = JSON.parse(readFileSync(path, 'utf8'));
  const ledger = loadMigrationLedger(ledgerOptions);
  require(plan.schemaVersion === 1 && identifier.test(plan.id) &&
    Number.isInteger(plan.baselineCount) && plan.baselineCount >= 41 &&
    Number.isInteger(plan.endCount) && plan.endCount > plan.baselineCount && plan.endCount <= ledger.length,
  'INVALID_INCREMENTAL_PLAN');
  require(hex.test(plan.ledgerSha256) && digest(ledger.slice(0, plan.endCount)) === plan.ledgerSha256,
    'PLAN_LEDGER_MISMATCH');
  require(ledger.every(e => sha256(e.sql) === e.sourceSha256), 'NON_CANONICAL_UTF8_SOURCE');
  require(Array.isArray(plan.steps) && plan.steps.length === plan.endCount - plan.baselineCount,
    'INVALID_INCREMENTAL_PLAN');
  for (const [i, step] of plan.steps.entries()) {
    require(step.version === ledger[plan.baselineCount + i].version, 'PLAN_SCOPE_MISMATCH');
    // Parse all bodies before opening any database connection, including on resume.
    checkedMigrationBody(ledger[plan.baselineCount + i].sql);
  }
  // The old ledger hashes describe a different serialization, not this target.
  // Unexplained legacy evidence is a hard stop, never an ignored mismatch.
  require(ledger.slice(0, 23).every(e => explainLegacyHistory(e)?.length === 1), 'UNEXPLAINED_LEGACY_HISTORY');
  require(Array.isArray(plan.baselineFunctions), 'INVALID_INCREMENTAL_PLAN');
  for (const f of [...plan.baselineFunctions, ...plan.steps.flatMap(s => s.functions ?? [])]) {
    require(typeof f.signature === 'string' && /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*\([a-z0-9_, ]*\)$/.test(f.signature) &&
      hex.test(f.bodySha256) && typeof f.securityDefiner === 'boolean' && identifier.test(f.language) &&
      Array.isArray(f.settings) && f.settings.every(s => typeof s === 'string'), 'INVALID_FUNCTION_CHECK');
  }
  // Deep freeze: callers cannot change the loaded, validated execution scope.
  const frozen = JSON.parse(JSON.stringify({plan, ledger: ledger.slice(0, plan.endCount)}));
  const freeze = value => { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; };
  return freeze(frozen);
}

async function history(client, loaded) {
  const {plan, ledger} = loaded;
  const {rows: [shape]} = await client.query(`SELECT c.relkind='r' AND c.relpersistence='p'
    AND NOT c.relrowsecurity AND NOT c.relispartition AND c.relowner='postgres'::regrole
    AND NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal)
    AND NOT EXISTS(SELECT 1 FROM pg_rewrite WHERE ev_class=c.oid)
    AND (SELECT count(*)=3 AND bool_and(
      (a.attname IN ('version','name') AND a.atttypid='text'::regtype) OR
      (a.attname='statements' AND a.atttypid='text[]'::regtype))
      FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped)
    AND EXISTS(SELECT 1 FROM pg_constraint k JOIN pg_attribute a ON a.attrelid=k.conrelid
      AND a.attname='version' WHERE k.conrelid=c.oid AND k.contype='p' AND k.conkey=ARRAY[a.attnum]) AS valid
    FROM pg_class c WHERE c.oid=to_regclass('supabase_migrations.schema_migrations')`);
  require(shape?.valid, 'HISTORY_TABLE_SHAPE_MISMATCH');
  const {rows} = await client.query(`SELECT version,name,statements,array_ndims(statements) AS dimensions,
    array_lower(statements,1) AS lower_bound FROM supabase_migrations.schema_migrations`);
  require(rows.length >= plan.baselineCount && rows.length <= plan.endCount, 'HISTORY_COUNT_OUTSIDE_PLAN');
  const byVersion = new Map(rows.map(row => [row.version, row]));
  require(byVersion.size === rows.length, 'DUPLICATE_HISTORY');
  for (const entry of ledger.slice(0, rows.length)) {
    const row = byVersion.get(entry.version);
    require(row?.name === entry.name && row.dimensions === 1 && row.lower_bound === 1 &&
      row.statements?.length === 1 && row.statements[0] === entry.sql, 'HISTORY_NOT_EXACT_LEDGER_PREFIX');
  }
  return rows.length;
}

async function checkFunctions(client, functions) {
  for (const f of functions) {
    const {rows: [actual]} = await client.query(`SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') AS hash,
      prosecdef AS definer,pg_get_userbyid(proowner) AS owner,proconfig AS settings,
      (SELECT lanname FROM pg_language WHERE oid=prolang) AS language,
      has_function_privilege('service_role',oid,'EXECUTE') AS backend,
      has_function_privilege('anon',oid,'EXECUTE') AS anon,
      has_function_privilege('authenticated',oid,'EXECUTE') AS authenticated
      FROM pg_proc WHERE oid=to_regprocedure($1)`, [f.signature]);
    require(actual?.hash === f.bodySha256 && actual.definer === f.securityDefiner && actual.owner === 'postgres' &&
      actual.language === f.language && JSON.stringify([...(actual.settings ?? [])].sort()) === JSON.stringify([...f.settings].sort()) &&
      actual.backend && !actual.anon && !actual.authenticated, 'FUNCTION_POSTCONDITION_MISMATCH');
  }
}

async function checkCatalog(client, loaded, count) {
  const functions = new Map(loaded.plan.baselineFunctions.map(f => [f.signature, f]));
  for (const [i, step] of loaded.plan.steps.entries()) {
    const applied = count > loaded.plan.baselineCount + i;
    if (applied) for (const f of step.functions ?? []) functions.set(f.signature, f);
    for (const signature of step.newFunctions ?? []) {
      const {rows: [r]} = await client.query('SELECT to_regprocedure($1) IS NOT NULL AS present', [signature]);
      require(r.present === applied, 'NEW_FUNCTION_STATE_MISMATCH');
    }
    if (step.privateSettings) {
      const {rows: [r]} = await client.query(`SELECT to_regnamespace('notification_settings_private') IS NOT NULL AS schema,
        to_regclass('notification_settings_private.settings') IS NOT NULL AS relation`);
      require(r.schema === applied && r.relation === applied, 'SETTINGS_STATE_MISMATCH');
      if (applied) {
        const {rows: [s]} = await client.query(`SELECT c.relkind='r' AND c.relrowsecurity
          AND c.relowner='postgres'::regrole
          AND NOT has_schema_privilege('anon',c.relnamespace,'USAGE')
          AND NOT has_schema_privilege('authenticated',c.relnamespace,'USAGE')
          AND NOT has_schema_privilege('service_role',c.relnamespace,'USAGE')
          AND NOT has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE')
          AND NOT has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE')
          AND NOT has_table_privilege('service_role',c.oid,'SELECT,INSERT,UPDATE,DELETE') AS valid
          FROM pg_class c WHERE c.oid='notification_settings_private.settings'::regclass`);
        require(s?.valid, 'SETTINGS_PRIVILEGES_MISMATCH');
      }
    }
    if (step.roomRename) {
      const {rows: [r]} = await client.query("SELECT has_column_privilege('service_role','public.rooms','room_name','UPDATE') AS allowed");
      require(r.allowed === applied, 'ROOM_RENAME_PRIVILEGE_MISMATCH');
    }
  }
  await checkFunctions(client, [...functions.values()]);
}

async function transaction(client, readOnly, action) {
  let began = false;
  try {
    await client.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN READ WRITE');
    began = true;
    await client.query("SET LOCAL search_path=pg_catalog; SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='60s'");
    const result = await action();
    await client.query(readOnly ? 'ROLLBACK' : 'COMMIT');
    began = false;
    return result;
  } finally {
    if (began) await client.query('ROLLBACK').catch(() => {});
  }
}

// Only accepts a dedicated connection, never a pool/transaction pooler. The CLI
// owns and closes it on every outcome, including an uncertain COMMIT result.
export async function runIncremental(client, {mode, target, loaded}) {
  require(['preflight','apply','audit'].includes(mode), 'INVALID_MODE');
  let locked = false;
  let primaryError;
  try {
    const before = await transaction(client, true, async () => {
      await identity(client, target);
      const {rows: [r]} = await client.query('SELECT pg_try_advisory_lock($1,$2) AS locked', lockKey);
      require(r.locked, 'MIGRATION_LOCK_BUSY'); locked = true;
      require((await client.query("SELECT current_setting('server_encoding')='UTF8' AND current_setting('client_encoding')='UTF8' AS valid")).rows[0].valid,
        'UTF8_REQUIRED');
      const count = await history(client, loaded);
      await checkCatalog(client, loaded, count);
      return count;
    });
    const summary = count => ({mode, plan: loaded.plan.id, applied: count, pending: loaded.plan.endCount-count});
    if (mode === 'preflight') return {status: 'ready', ...summary(before)};
    if (mode === 'audit') {
      require(before === loaded.plan.endCount, 'AUDIT_REQUIRES_COMPLETE_PLAN');
      return {status: 'passed', ...summary(before)};
    }
    // Commit one migration at a time. A new session must revalidate the exact
    // history prefix after any failure, including COMMIT acknowledgement loss.
    let count = before;
    for (const entry of loaded.ledger.slice(before)) {
      await transaction(client, false, async () => {
        await identity(client, target);
        await client.query('LOCK TABLE supabase_migrations.schema_migrations IN SHARE ROW EXCLUSIVE MODE');
        require(await history(client, loaded) === count, 'HISTORY_CHANGED_DURING_APPLY');
        await checkCatalog(client, loaded, count);
        await client.query(checkedMigrationBody(entry.sql));
        const inserted = await client.query(`INSERT INTO supabase_migrations.schema_migrations(version,name,statements)
          VALUES($1,$2,$3)`, [entry.version, entry.name, [entry.sql]]);
        require(inserted.rowCount === 1, 'HISTORY_INSERT_FAILED');
        require(await history(client, loaded) === count + 1, 'HISTORY_RECORD_MISMATCH');
        await checkCatalog(client, loaded, count + 1);
      });
      count++;
    }
    return {status: before === count ? 'already_applied' : 'applied', ...summary(count)};
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    if (locked) {
      try {
        const {rows: [r]} = await client.query('SELECT pg_advisory_unlock($1,$2) AS unlocked', lockKey);
        require(r.unlocked, 'MIGRATION_LOCK_RELEASE_FAILED');
      } catch (error) {
        await client.end().catch(() => {});
        if (primaryError) primaryError.cleanupErrors = [...(primaryError.cleanupErrors ?? []), error];
        else throw error;
      }
    }
  }
}

export {validateHostedTarget};
