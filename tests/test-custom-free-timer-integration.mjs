import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Agent, request as httpRequest } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { cleanEnv, createStack, waitFor } from './helpers/issue36-stack.mjs';
import { cleanupCustomTimer } from './helpers/custom-timer-cleanup.mjs';
import { loadMigrationLedger } from '../scripts/db/ledger.mjs';
import { transactionBody } from '../verification/issue35/sql-transactions.mjs';

// This historical upgrade profile deliberately targets migration 39.
const historicalMigrations = loadMigrationLedger().filter(entry => entry.version <= '20261210000000');
assert.equal(historicalMigrations.length, 39);
assert.equal(historicalMigrations.at(-1).file, '20261210000000_custom_free_timer.sql');
const fingerprint = text => createHash('sha256').update(text).digest('hex');
const logNames = ['regression-basic.log', 'regression-integration-v2.log', 'regression-integration.log', 'regression-ledger.log'];
const logHashes = () => Object.fromEntries(logNames.map(name => [name, existsSync(name) ? fingerprint(readFileSync(name)) : null]));
const originalSecuritySql = `select jsonb_agg(jsonb_build_object(
  'oid',p.oid,'signature',p.oid::regprocedure::text,'owner',p.proowner::regrole::text,
  'acl',p.proacl,'definer',p.prosecdef,'config',p.proconfig,
  'result',pg_get_function_result(p.oid),'arguments',pg_get_function_arguments(p.oid),
  'unchangedBody',case when p.oid in ('public.set_profile_is_free(uuid,boolean,integer)'::regprocedure,
    'public.extend_profile_is_free(uuid)'::regprocedure,
    'public.extend_profile_is_free_from_notification(uuid,uuid)'::regprocedure)
    then null else md5(pg_get_functiondef(p.oid)) end) order by p.oid)
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname in ('public','push_private') and p.prokind='f';`;
const dataSql = `select jsonb_build_object(
  'profiles',(select jsonb_agg(to_jsonb(p) order by id) from public.profiles p),
  'claims',(select jsonb_agg(to_jsonb(c) order by id) from public.free_end_notification_claims c),
  'events',(select jsonb_agg(to_jsonb(e) order by id) from public.member_free_events e),
  'outbox',(select jsonb_agg(to_jsonb(o) order by id) from public.member_free_notifications o),
  'rooms',(select jsonb_agg(to_jsonb(r) order by id) from public.rooms r),
  'members',(select jsonb_agg(to_jsonb(m) order by room_id,user_id) from public.room_members m));`;

for (const scenario of ['fresh-39', 'upgrade-38-to-39', 'fresh-current']) {
  const migrations = scenario === 'fresh-current' ? loadMigrationLedger() : historicalMigrations;
  const latest = migrations.at(-1);
  // Current ledger: 40 changes Auth's body; 41 passes the verified actor in four chat
  // bodies. The additive Issue 72 v2 RPC is verified by its own integration test;
  // all pre-existing signatures/security/bodies still compare across the last migration.
  const securitySql = scenario === 'fresh-current'
    ? originalSecuritySql.replace("case when p.oid in (", `case when p.oid in (
        'public.handle_new_user()'::regprocedure,
        'public.chat_send_message(uuid,uuid,text,uuid)'::regprocedure,
        'public.chat_delete_message(uuid,uuid,uuid)'::regprocedure,
        'public.chat_list_messages(uuid,uuid,integer,jsonb)'::regprocedure,
        'public.chat_list_message_events(uuid,uuid,text,integer,jsonb)'::regprocedure) or p.oid in (`)
        .replace("and p.prokind='f'", "and p.prokind='f' and p.proname<>'validate_chat_message_notification_v2'")
    : originalSecuritySql;
  test(`custom timer: ${scenario}, real Auth/HTTP/DB`, { timeout: 420000 }, async t => {
    const report = { scenario, baseHead: execFileSync('git', ['rev-parse', 'HEAD'], { env: cleanEnv, encoding: 'utf8' }).trim(),
      status: 'running', versions: [], cases: [], cleanup: 'pending', logHashesBefore: logHashes() };
    const directory = '.runtime/custom-free-timer/integration';
    mkdirSync(directory, { recursive: true });
    const save = () => writeFileSync(`${directory}/${scenario}.json`, JSON.stringify(report, null, 2) + '\n');
    let beforeSecurity;
    const stack = createStack(t.signal, {
      matchGatewayIssuer: true,
      migrationThrough: scenario === 'upgrade-38-to-39' ? migrations.at(-2).version : latest.version,
      onMigration(version) {
        report.versions.push(version);
        if (version === migrations.at(-2).version) beforeSecurity = stack.query(securitySql);
        save();
      },
    });
    const agent = new Agent({ proxyEnv: {} });
    const origins = new Set();
    let server;
    async function call(base, path, jwt, body, method = body === undefined ? 'GET' : 'POST') {
      assert.ok(origins.has(base));
      const url = new URL(path, base);
      assert.equal(url.origin, base);
      assert.equal(url.hostname, '127.0.0.1');
      assert.equal(url.protocol, 'http:');
      return new Promise((resolve, reject) => {
        const req = httpRequest(url, { agent, method, signal: AbortSignal.any([t.signal, AbortSignal.timeout(12000)]),
          headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' } }, res => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', chunk => { raw += chunk; });
          res.on('error', reject);
          res.on('end', () => {
            try {
              assert.ok(res.statusCode < 300 || res.statusCode >= 400, 'No redirects allowed');
              resolve({ status: res.statusCode, data: raw ? JSON.parse(raw) : null });
            } catch (error) { reject(error); }
          });
        });
        req.on('error', reject);
        req.end(body === undefined ? undefined : JSON.stringify(body));
      });
    }
    async function run(name, fn) {
      const entry = { name, status: 'running' };
      report.cases.push(entry); save();
      let passed = false;
      await t.test(name, async () => { await fn(); passed = true; });
      entry.status = passed ? 'passed' : 'failed'; save();
      assert.ok(passed, `Stopping after failed case: ${name}`);
    }
    try {
      save();
      const cfg = await stack.start(); origins.add(cfg.url);
      let jwt, actor, recipient;
      async function createActor(login) {
        const email = `${randomUUID()}@example.invalid`, password = randomBytes(24).toString('hex');
        const created = await call(cfg.url, '/auth/v1/admin/users', cfg.service,
          { email, password, email_confirm: true, user_metadata: { username: 'timer integration' } });
        assert.ok([200, 201].includes(created.status));
        if (login) {
          const session = await call(cfg.url, '/auth/v1/token?grant_type=password', cfg.anon, { email, password });
          assert.equal(session.status, 200);
          jwt = session.data.access_token;
        }
        return created.data.id;
      }
      actor = await createActor(true); recipient = await createActor(false);
      const existingGroup = JSON.parse(stack.query(`begin; set local role service_role;
        select public.group_mvp_execute('create','${actor}','{"name":"timer existing data"}'); commit;`));
      assert.equal(existingGroup.status, 201);
      const joined = JSON.parse(stack.query(`begin; set local role service_role;
        select public.group_mvp_execute('join','${recipient}',
          jsonb_build_object('invite_code','${existingGroup.data.invite_code}')); commit;`));
      assert.equal(joined.status, 201);
      stack.query(`begin; set local role service_role;
        select * from public.set_profile_is_free('${recipient}',true,null);
        select * from public.set_profile_is_free('${actor}',true,60); commit;`);
      const initialClaim = randomUUID();
      stack.query(`insert into public.free_end_notification_claims(id,user_id,free_until,status,sent_at)
        select '${initialClaim}',id,free_until,'sent',now() from public.profiles where id='${actor}'`);
      assert.ok(Number(stack.query('select count(*) from public.member_free_notifications')) > 0, 'Existing outbox must be nonempty');
      if (scenario === 'upgrade-38-to-39') {
        await run('apply only migration 39 over populated migration-38 schema', async () => {
          assert.deepEqual(report.versions, migrations.slice(0, -1).map(m => m.version));
          const before = stack.query(dataSql);
          beforeSecurity = stack.query(securitySql);
          stack.query('begin; set local role postgres;\n' + transactionBody(latest.sql) + '\ncommit;');
          report.versions.push(latest.version);
          assert.equal(stack.query(dataSql), before, 'Upgrade changed existing data');
          report.upgradeDataFingerprint = fingerprint(before);
          // Rest has been running since migration 38; reload the schema cache explicitly.
          stack.query("notify pgrst, 'reload schema';");
        });
      }
      await run(`all ${migrations.length} ledger migrations committed; RPC security and unrelated bodies unchanged`, async () => {
        assert.deepEqual(report.versions, migrations.map(m => m.version));
        const after = stack.query(securitySql);
        assert.equal(after, beforeSecurity);
        report.rpcSecurityFingerprint = fingerprint(after);
        report.rpcCount = JSON.parse(after).length;
        const privileges = stack.query(`select jsonb_agg(jsonb_build_object(
          'signature',p.oid::regprocedure::text,'owner',p.proowner::regrole::text,
          'definer',p.prosecdef,'config',p.proconfig,
          'anon',has_function_privilege('anon',p.oid,'execute'),
          'authenticated',has_function_privilege('authenticated',p.oid,'execute'),
          'service',has_function_privilege('service_role',p.oid,'execute')) order by p.oid)
          from pg_proc p where p.oid in ('public.set_profile_is_free(uuid,boolean,integer)'::regprocedure,
          'public.extend_profile_is_free(uuid)'::regprocedure,
          'public.extend_profile_is_free_from_notification(uuid,uuid)'::regprocedure);`);
        report.timerRpcPrivileges = JSON.parse(privileges);
        for (const rpc of report.timerRpcPrivileges) {
          assert.equal(rpc.owner, 'postgres'); assert.equal(rpc.definer, false);
          assert.deepEqual(rpc.config, ['search_path=""']);
          assert.equal(rpc.anon, false); assert.equal(rpc.authenticated, false);
          assert.equal(rpc.service, !rpc.signature.includes('from_notification'));
        }
      });
      const password = randomBytes(24).toString('hex');
      stack.query(`create role imahima_device_api_login login noinherit password '${password}';
        grant imahima_device_verifier to imahima_device_api_login with admin false, inherit false, set true;`);
      const relay = await stack.openPostgresRelay();
      const messages = [];
      const child = spawn(process.execPath, ['--require', './tests/helpers/custom-timer-http-guard.cjs', '--import', 'tsx', 'server/index.ts'], {
        windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: { ...cleanEnv,
          DOTENV_CONFIG_PATH: process.platform === 'win32' ? 'NUL' : '/dev/null', DOTENV_CONFIG_QUIET: 'true',
          HOST: '127.0.0.1', PORT: '0', SUPABASE_URL: cfg.url, SUPABASE_SERVICE_ROLE_KEY: cfg.service,
          DEVICE_VERIFIER_DATABASE_URL: `postgresql://imahima_device_api_login:${password}@127.0.0.1:${relay.port}/postgres?sslmode=disable`,
          FREE_END_NOTIFICATIONS_ENABLED: 'false', MEMBER_FREE_NOTIFICATIONS_ENABLED: 'false', CHAT_MESSAGE_NOTIFICATIONS_ENABLED: 'false',
        },
      });
      let ended = false, startupError;
      const done = new Promise(resolve => child.once('close', (code, signal) => { ended = true; resolve({ code, signal }); }));
      server = { child, done, get ended() { return ended; } };
      child.once('error', error => { startupError = error; });
      child.stdout.resume(); child.stderr.resume(); child.on('message', message => messages.push(message));
      const bound = await waitFor(() => {
        assert.ok(!ended && !startupError, 'Production entrypoint failed to start');
        return messages.find(message => message.type === 'express-bound');
      }, 'timer Express binding', t.signal);
      const api = `http://127.0.0.1:${bound.port}`; origins.add(api);
      assert.equal((await call(api, '/api/health', jwt)).status, 200);
      const request = (path, body, method = 'POST', token = jwt) => call(api, path, token, body, method);
      const set = async (is_free, duration_minutes) => request('/api/profiles/me/is-free',
        { is_free, ...(duration_minutes === undefined ? {} : { duration_minutes }) }, 'PUT');
      const profile = () => JSON.parse(stack.query(`select to_jsonb(p) from public.profiles p where id='${actor}'`));
      const sentClaim = () => {
        const id = randomUUID();
        stack.query(`insert into public.free_end_notification_claims(id,user_id,free_until,status,sent_at)
          select '${id}',id,free_until,'sent',now() from public.profiles where id='${actor}'`);
        return id;
      };
      const equalsDb = response => {
        assert.equal(response.status, 200);
        const p = profile();
        assert.equal(response.data.is_free, p.is_free);
        assert.equal(response.data.free_until === null ? null : Date.parse(response.data.free_until),
          p.free_until === null ? null : Date.parse(p.free_until));
      };
      for (const minutes of [1, 1440, 45]) {
        await run(`HTTP setter ${minutes} minutes persists and re-ON preserves deadline`, async () => {
          assert.equal((await set(false)).status, 200);
          const result = await set(true, minutes); equalsDb(result);
          const remaining = Number(stack.query(`select extract(epoch from free_until-clock_timestamp()) from public.profiles where id='${actor}'`));
          assert.ok(remaining <= minutes * 60 && remaining > minutes * 60 - 30);
          const repeat = await set(true, 120); equalsDb(repeat);
          assert.deepEqual(repeat.data, result.data);
        });
      }
      for (const value of [null, undefined]) {
        await run(`HTTP unlimited ON via ${value === null ? 'null' : 'omission'}`, async () => {
          await set(false); const result = await set(true, value); equalsDb(result);
          assert.deepEqual(result.data, { is_free: true, free_until: null });
          assert.deepEqual((await set(true, 1)).data, result.data);
        });
      }
      await run('HTTP 400 invalid types/ranges on ON and OFF leave DB unchanged', async () => {
        const before = stack.query(dataSql);
        for (const isFree of [true, false]) {
          for (const value of [0, -1, 1441, 1.5, '60', true, false, [], {}]) {
            const result = await set(isFree, value);
            assert.equal(result.status, 400);
            assert.equal(result.data.error, 'duration_minutes must be an integer between 1 and 1440, or null');
          }
        }
        assert.equal(stack.query(dataSql), before);
      });
      await run('both HTTP extension paths return 409 free-timer-limit with no DB mutation', async () => {
        await set(false); equalsDb(await set(true, 1440));
        const claim = sentClaim();
        const before = stack.query(dataSql);
        for (const [path, body] of [['extend', undefined], ['extend-from-notification', { claim_id: claim }]]) {
          const result = await request('/api/profiles/me/is-free/' + path, body);
          assert.equal(result.status, 409);
          assert.deepEqual(result.data, { error: 'Cannot extend: remaining time would exceed 24 hours', code: 'free-timer-limit' });
          assert.equal(stack.query(dataSql), before, `${path}: rejection changed DB`);
        }
      });
      await run('normal +30m, live-session notification +30m, replay rejection and unchanged ON period', async () => {
        await set(false); equalsDb(await set(true, 1));
        const before = profile();
        const events = stack.query('select count(*) from public.member_free_events');
        const normal = await request('/api/profiles/me/is-free/extend'); equalsDb(normal);
        assert.equal(Date.parse(normal.data.free_until) - Date.parse(before.free_until), 30 * 60000);
        const claim = sentClaim();
        const notified = await request('/api/profiles/me/is-free/extend-from-notification', { claim_id: claim }); equalsDb(notified);
        assert.equal(Date.parse(notified.data.free_until) - Date.parse(normal.data.free_until), 30 * 60000);
        assert.equal(profile().free_period_id, before.free_period_id);
        assert.equal(stack.query('select count(*) from public.member_free_events'), events);
        const snapshot = stack.query(dataSql);
        const replay = await request('/api/profiles/me/is-free/extend-from-notification', { claim_id: claim });
        assert.equal(replay.status, 409);
        assert.equal(replay.data.error, 'Cannot extend: free_until has changed since notification');
        assert.equal(stack.query(dataSql), snapshot);
      });
      await run('auto-OFF and expired re-ON remain functional', async () => {
        stack.query(`begin; set local role postgres;
          update public.profiles set is_free=true,free_until=clock_timestamp()-interval '1 second' where id='${actor}';
          select public.auto_expire_free_status(); commit;`);
        assert.equal(profile().is_free, false); assert.equal(profile().free_until, null);
        equalsDb(await set(true, 1));
        stack.query(`begin; set local role postgres;
          update public.profiles set free_until=clock_timestamp()-interval '1 second' where id='${actor}'; commit;`);
        equalsDb(await set(true, 1));
        assert.ok(Date.parse(profile().free_until) > Date.now());
      });
      await run('client RPC execution stays denied; service cannot bypass notification session gateway', async () => {
        for (const [role, token] of [['anon', cfg.anon], ['authenticated', jwt], ['service_role', cfg.service]]) {
          for (const name of ['set_profile_is_free', 'extend_profile_is_free', 'extend_profile_is_free_from_notification']) {
            if (role === 'service_role' && name !== 'extend_profile_is_free_from_notification') continue;
            const body = { target_profile_id: actor, ...(name === 'set_profile_is_free' ? { new_is_free: true, duration_minutes: 1 } : {}),
              ...(name.endsWith('from_notification') ? { claim_id: initialClaim } : {}) };
            const result = await call(cfg.url, '/rest/v1/rpc/' + name, token, body);
            assert.ok([401, 403, 404].includes(result.status), `${role} unexpectedly executed ${name}`);
          }
        }
      });
      child.send({ type: 'guard-status' });
      const guard = await waitFor(() => messages.find(message => message.type === 'guard-status'), 'outbound guard status', t.signal);
      assert.equal(guard.blocked, 0); report.outboundGuard = 'passed';
      assert.ok((cfg.traffic.get('/rest/v1/rpc/set_profile_is_free 200') ?? 0) > 0);
      assert.ok((cfg.traffic.get('/rest/v1/rpc/extend_profile_is_free 200') ?? 0) > 0);
      report.transport = 'real GoTrue + production Express + PostgREST setter/normal extender + live-session PG notification wrapper';
      report.status = 'passed';
    } finally {
      try {
        await cleanupCustomTimer({ server, agent, stack });
        report.cleanup = 'passed';
      } catch (error) { report.cleanup = 'failed'; throw error; }
      finally {
        report.logHashesAfter = logHashes();
        assert.deepEqual(report.logHashesAfter, report.logHashesBefore);
        if (report.status !== 'passed' || report.cleanup !== 'passed') report.status = 'failed';
        save();
      }
    }
  });
}

test('custom timer cleanup removes a real isolated stack after an abnormal server exit', { timeout: 120000 }, async t => {
  const stack = createStack(t.signal);
  const agent = new Agent({ proxyEnv: {} });
  const report = { status: 'running', serverExit: null, agentDestroyed: false, stackStopped: false,
    containersRemoved: false, networkRemoved: false };
  const directory = '.runtime/coderabbit-timer';
  mkdirSync(directory, { recursive: true });
  try {
    await stack.start();
    const run = stack.query("select shobj_description(oid,'pg_database') from pg_database where datname=current_database()");
    assert.match(run, /^[a-f0-9-]{36}$/);
    const inventory = kind => execFileSync('docker', kind === 'container'
      ? ['ps', '-aq', '--filter', `label=imahima.issue36.run=${run}`]
      : ['network', 'ls', '-q', '--filter', `label=imahima.issue36.run=${run}`],
    { env: cleanEnv, encoding: 'utf8' }).trim();
    assert.notEqual(inventory('container'), ''); assert.notEqual(inventory('network'), '');
    // Real HTTP child, with a deliberate nonzero exit after it has bound loopback.
    const child = spawn(process.execPath, ['-e',
      "const s=require('node:http').createServer();s.listen(0,'127.0.0.1',()=>s.close(()=>process.exit(23)));"],
    { env: cleanEnv, windowsHide: true, stdio: 'ignore' });
    const [code, signal] = await once(child, 'close');
    report.serverExit = code; assert.equal(code, 23);
    await assert.rejects(cleanupCustomTimer({
      server: { child, done: Promise.resolve({ code, signal }), ended: true },
      agent: { destroy() { agent.destroy(); report.agentDestroyed = true; } },
      stack: { async stop() { await stack.stop(); report.stackStopped = true; } },
    }), error => error.code === 'ERR_ASSERTION' && error.actual === 23);
    assert.equal(report.agentDestroyed, true); assert.equal(report.stackStopped, true);
    assert.equal(inventory('container'), ''); report.containersRemoved = true;
    assert.equal(inventory('network'), ''); report.networkRemoved = true;
    report.status = 'passed';
  } finally {
    // Recovery also runs if startup or an assertion fails before the expected cleanup.
    try { agent.destroy(); } finally {
      try { await stack.stop(); }
      finally { writeFileSync(`${directory}/cleanup-fault.json`, JSON.stringify(report, null, 2) + '\n'); }
    }
  }
});
