import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Agent, request } from 'node:http';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { normalizeDisplayName } from '../lib/display-name.ts';
import { createWebLogoutFlow } from '../lib/web-logout-flow.ts';
import { jwtSessionId } from '../lib/session-identity.ts';
import { loadSource } from './helpers/load-source.ts';
import { createStack, waitFor } from './helpers/issue36-stack.mjs';
import { loadMigrationLedger } from '../scripts/db/ledger.mjs';
import { transactionBody } from '../verification/issue35/sql-transactions.mjs';

const literal = value => "'" + value.replaceAll("'", "''") + "'";
const cases = JSON.parse(readFileSync('tests/fixtures/display-name-cases.json', 'utf8'));
const security = `select jsonb_build_object(
 'functions',(select jsonb_agg(jsonb_build_object('oid',p.oid,'owner',proowner,'acl',proacl,'definer',prosecdef,'config',proconfig,
   'signature',p.oid::regprocedure::text,'result',pg_get_function_result(p.oid),
   'body',case when p.oid='public.handle_new_user()'::regprocedure then null else md5(pg_get_functiondef(p.oid)) end) order by p.oid)
   from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','push_private','chat_private')),
 'tables',(select jsonb_agg(jsonb_build_object('oid',oid,'owner',relowner,'acl',relacl,'rls',relrowsecurity) order by oid) from pg_class where relnamespace='public'::regnamespace),
 'columns',(select jsonb_agg(jsonb_build_array(attrelid,attnum,attacl) order by attrelid,attnum) from pg_attribute where attrelid in(select oid from pg_class where relnamespace='public'::regnamespace)),
 'policies',(select jsonb_agg(to_jsonb(p) order by policyname) from pg_policies p where schemaname='public'));`;

function localFetch(cfg, agent, signal) {
    return (input, init) => new Promise((resolve, reject) => {
        const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
        assert.equal(url.origin, cfg.url); assert.equal(url.hostname, '127.0.0.1');
        const req = request(url, { agent, method: init?.method,
            signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
            headers: Object.fromEntries(new Headers(init?.headers)) }, res => {
            const parts = [];
            res.on('data', part => parts.push(part)); res.on('error', reject);
            res.on('end', () => {
                if (res.statusCode >= 300 && res.statusCode < 400) return reject(new Error('Redirect refused'));
                resolve(new Response([204, 205, 304].includes(res.statusCode) ? null : Buffer.concat(parts).toString('utf8'),
                    { status: res.statusCode, headers: { 'content-type': 'application/json' } }));
            });
        });
        req.on('error', reject); req.end(init?.body);
    });
}

for (const upgrade of [false, true]) {
    test(`signup display name: ${upgrade ? 'populated upgrade' : 'fresh rebuild'}, real Auth and DB`, { timeout: 600000 }, async t => {
        const versions = [];
        const stack = createStack(t.signal, { allowSignup: true, migrationThrough: upgrade ? '20261210000000' : undefined,
            onMigration: version => versions.push(version) });
        const agent = new Agent({ proxyEnv: {} });
        try {
            const cfg = await stack.start();
            assert.deepEqual(versions, (upgrade ? loadMigrationLedger().slice(0, 39) : loadMigrationLedger()).map(m => m.version));
            const isolatedFetch = localFetch(cfg, agent, t.signal);
            const client = createClient(cfg.url, cfg.anon, { global: { fetch: isolatedFetch }, auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
            const auth = loadSource('lib/auth.ts', {
                './supabase': { supabase: client }, './display-name': { normalizeDisplayName },
                './logout': { logoutFlow: { authenticate: operation => operation() } },
            });
            // Independent Unicode boundary samples compare JS and SQL acceptance/normalization.
            const boundaries = [1, 9, 10, 13, 31, 32, 33, 126, 127, 159, 160, 161, 173,
                847, 1536, 1541, 1564, 1757, 1807, 2192, 2274, 4447, 4448, 5760,
                6068, 6155, 6159, 8191, 8192, 8202, 8203, 8204, 8205, 8206, 8207,
                8232, 8238, 8239, 8287, 8288, 8303, 12288, 12644, 65024, 65037,
                65038, 65039, 65279, 65440, 65520, 65531, 69821, 69837, 78896,
                78933, 113824, 119155, 119162, 917504, 917505, 917631, 917760, 921599, 921600];
            const parity = boundaries.flatMap(point => [String.fromCodePoint(point), `a${String.fromCodePoint(point)}b`])
                .map(input => {
                    try { return { input, expected: normalizeDisplayName(input) }; }
                    catch { return { input, expected: null }; }
                });
            let legacy, legacyNull;
            const password = 'Isolated-password-54!';
            if (upgrade) {
                const email = `legacy-${randomUUID()}@example.com`;
                const result = await client.auth.signUp({ email, password });
                assert.equal(result.error, null); legacy = { id: result.data.user.id, email };
                stack.query(`update public.profiles set username='' where id=${literal(legacy.id)}`);
                const nullEmail = `legacy-null-${randomUUID()}@example.com`;
                const nullResult = await client.auth.signUp({ email: nullEmail, password });
                assert.equal(nullResult.error, null); legacyNull = { id: nullResult.data.user.id, email: nullEmail };
                stack.query(`update public.profiles set username=null where id=${literal(legacyNull.id)};`);
                const beforeData = stack.query('select jsonb_agg(to_jsonb(p) order by id) from public.profiles p');
                const beforeSecurity = stack.query(security);
                const migration = loadMigrationLedger().find(m => m.version === '20261211000000');
                stack.query('begin; set local role postgres;\n' + transactionBody(migration.sql) + '\ncommit;');
                versions.push(migration.version);
                assert.deepEqual(versions, loadMigrationLedger().slice(0, 40).map(m => m.version));
                assert.equal(stack.query(security), beforeSecurity, 'Existing owners/ACL/RLS/function identity changed');
                assert.equal(stack.query('select jsonb_agg(to_jsonb(p) order by id) from public.profiles p'), beforeData);
                assert.equal((await client.auth.signInWithPassword({ email, password })).error, null);
                assert.equal((await client.auth.signInWithPassword({ email: nullEmail, password })).error, null);
                // Populate legacy users and chat BEFORE 41; compare stored data across the upgrade.
                stack.query(`insert into public.users(username) values('Preserved legacy user');
                    begin; set local role service_role;
                    do $$ declare g jsonb; begin
                      g:=public.group_mvp_execute('create',${literal(legacy.id)},'{"name":"Before privacy"}');
                      perform public.chat_send_message(${literal(legacy.id)},(g#>>'{data,group,id}')::uuid,'Before privacy history',gen_random_uuid());
                    end $$; commit;`);
                const privacyData = `select jsonb_build_object(
                    'profiles',(select jsonb_agg(to_jsonb(p) order by id) from public.profiles p),
                    'users',(select jsonb_agg(to_jsonb(u) order by id) from public.users u),
                    'messages',(select jsonb_agg(to_jsonb(m) order by id) from public.messages m),
                    'events',(select jsonb_agg(to_jsonb(e) order by room_id,event_seq) from public.room_message_events e));`;
                const beforePrivacy = stack.query(privacyData);
                const privacy = loadMigrationLedger().find(m => m.version === '20261212000000');
                stack.query('begin; set local role postgres;\n' + transactionBody(privacy.sql) + '\ncommit;');
                versions.push(privacy.version);
                assert.deepEqual(versions, loadMigrationLedger().slice(0, 41).map(m => m.version));
                // Keep migration 40/41's historical assertions, then exercise
                // display-name updates against every later feature migration.
                for (const feature of loadMigrationLedger().slice(41)) {
                    stack.query('begin; set local role postgres;\n' + transactionBody(feature.sql) + '\ncommit;');
                    versions.push(feature.version);
                }
                assert.deepEqual(versions, loadMigrationLedger().map(m => m.version));
                assert.equal(stack.query('select jsonb_agg(to_jsonb(p) order by id) from public.profiles p'), beforeData);
                assert.equal(stack.query(privacyData), beforePrivacy, 'Migration 41 changed stored profile/users/chat data');
            }
            stack.query(`do $$ declare r record; actual text; begin
                for r in select * from jsonb_to_recordset(${literal(JSON.stringify(parity))}::jsonb) as x(input text,expected text) loop
                    begin
                        actual := signup_private.normalize_username(r.input);
                        if r.expected is null or actual is distinct from r.expected then raise exception 'Unicode policy mismatch'; end if;
                    exception when invalid_parameter_value then
                        if r.expected is not null then raise exception 'SQL rejected JS-valid name'; end if;
                    end;
                end loop;
            end $$;`);
            const count = () => stack.query('select (select count(*) from auth.users)||\'|\'||(select count(*) from public.profiles)');
            for (const [name, input, expected] of cases) {
                await t.test(`real signup: ${name}`, async () => {
                    const before = count();
                    const email = `${randomUUID()}@example.com`;
                    // Send the EXACT original input to both validators, including valid whitespace.
                    let jsValue = null;
                    try { jsValue = normalizeDisplayName(input); } catch { /* rejected */ }
                    assert.equal(jsValue, expected, 'JS disagrees with independent fixture');
                    const result = await client.auth.signUp({ email, password, options: { data: { username: input } } });
                    if (expected === null) {
                        assert.ok(result.error, name); assert.equal(count(), before, 'Auth/profile rollback failed');
                    } else {
                        assert.equal(result.error, null);
                        const id = result.data.user.id;
                        assert.equal(stack.query(`select username from public.profiles where id=${literal(id)}`), jsValue);
                    }
                });
            }
            // Check missing metadata independently of explicit null.
            const before = count();
            assert.ok((await client.auth.signUp({ email: `${randomUUID()}@example.com`, password })).error);
            assert.equal(count(), before);
            // Force an unrelated profile-storage failure after name validation.
            stack.query(`create function signup_private.test_storage_failure() returns trigger language plpgsql as $$
                begin if new.username='storage failure' then raise exception 'injected storage failure'; end if; return new; end $$;
                create trigger zz_test_storage_failure before insert on public.profiles for each row execute function signup_private.test_storage_failure();`);
            try {
                const beforeFailure = count();
                const failed = await auth.signUpUser(`${randomUUID()}@example.com`, password, 'storage failure');
                assert.ok(failed.error); assert.equal(failed.user, null); assert.equal(count(), beforeFailure);
            } finally {
                stack.query('drop trigger zz_test_storage_failure on public.profiles; drop function signup_private.test_storage_failure();');
            }
            const users = [];
            for (let i = 0; i < 2; i++) {
                const result = await client.auth.signUp({ email: `${randomUUID()}@example.com`, password, options: { data: { username: '同名' } } });
                assert.equal(result.error, null); users.push(result.data.user.id);
            }
            const actor = users[0], other = users[1];
            stack.query(`begin; do $$ begin
                delete from public.profiles where id=${literal(actor)};
                begin
                    insert into public.profiles(id,username) values(${literal(actor)},null);
                    raise exception 'Invalid direct profile insert accepted';
                exception when invalid_parameter_value then null; end;
                end $$; rollback;`);
            const actorSql = `set local role authenticated; select set_config('request.jwt.claim.sub',${literal(actor)},true); select set_config('request.jwt.claims',${literal(JSON.stringify({ sub: actor, role: 'authenticated' }))},true);`;
            stack.query(`begin; ${actorSql} update public.profiles set username='　変更 😀　' where id=${literal(actor)}; commit;`);
            assert.equal(stack.query(`select username from public.profiles where id=${literal(actor)}`), '変更 😀');
            // Every serializable string vector checks the direct update path against JS.
            for (const [name, input, expected] of cases.filter(([, input]) => typeof input === 'string' && !input.includes('\0'))) {
                if (expected === null) {
                    stack.query(`begin; ${actorSql} do $$ begin
                        begin update public.profiles set username=${literal(input)} where id=${literal(actor)};
                        raise exception 'Invalid update accepted'; exception when invalid_parameter_value then null; end;
                        end $$; rollback;`);
                } else {
                    assert.equal(normalizeDisplayName(input), expected, name);
                    stack.query(`begin; ${actorSql} update public.profiles set username=${literal(input)} where id=${literal(actor)}; commit;`);
                    assert.equal(stack.query(`select username from public.profiles where id=${literal(actor)}`), expected);
                }
            }
            stack.query(`begin; ${actorSql} update public.profiles set username='forbidden' where id=${literal(other)}; commit;`);
            assert.equal(stack.query(`select username from public.profiles where id=${literal(other)}`), '同名');
            stack.query(`begin; ${actorSql} update public.profiles set username='表示名 😀' where id=${literal(actor)}; commit;`);
            const updated = await client.from('profiles').update({ username: '　通知名　' }).eq('id', other).select('username');
            assert.equal(updated.error, null);
            assert.equal(updated.data[0].username, '通知名');
            const invalidUpdate = await client.from('profiles').update({ username: '　' }).eq('id', other);
            assert.ok(invalidUpdate.error);
            assert.equal(stack.query(`select username from public.profiles where id=${literal(other)}`), '通知名');
            if (legacy) {
                stack.query(`begin; set local role service_role; select * from public.set_profile_is_free(${literal(legacy.id)},true,60); commit;`);
                stack.query(`begin; set local role authenticated;
                    select set_config('request.jwt.claim.sub',${literal(legacy.id)},true);
                    select set_config('request.jwt.claims',${literal(JSON.stringify({ sub: legacy.id, role: 'authenticated' }))},true);
                    update public.profiles set username=username,coment='legacy edit' where id=${literal(legacy.id)}; commit;`);
                assert.equal(stack.query(`select username='' and is_free from public.profiles where id=${literal(legacy.id)}`), 't');
                stack.query(`begin; set local role service_role; select * from public.set_profile_is_free(${literal(legacyNull.id)},true,60); commit;`);
                stack.query(`begin; set local role authenticated;
                    select set_config('request.jwt.claim.sub',${literal(legacyNull.id)},true);
                    select set_config('request.jwt.claims',${literal(JSON.stringify({ sub: legacyNull.id, role: 'authenticated' }))},true);
                    update public.profiles set username=username,coment='null legacy edit' where id=${literal(legacyNull.id)}; commit;`);
                assert.equal(stack.query(`select username is null and is_free and coment='null legacy edit' from public.profiles where id=${literal(legacyNull.id)}`), 't');
            }
            await t.test('anon and service_role cannot update profile names', async () => {
                for (const role of ['anon', 'service_role']) {
                    stack.query(`begin; set local role ${role}; do $$ begin
                        begin update public.profiles set username='forbidden' where id=${literal(actor)};
                        raise exception 'Unauthorized name update accepted'; exception when insufficient_privilege then null; end;
                    end $$; rollback;`);
                    const denied = createClient(cfg.url, role === 'anon' ? cfg.anon : cfg.service, {
                        global: { fetch: isolatedFetch }, auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
                    });
                    assert.ok((await denied.from('profiles').update({ username: 'forbidden' }).eq('id', actor)).error);
                    assert.equal(stack.query(`select username from public.profiles where id=${literal(actor)}`), '表示名 😀');
                }
            });
            // Use production DB RPCs and persisted outboxes, without sending real Push.
            const owner = legacy?.id ?? actor;
            const group = JSON.parse(stack.query(`begin; set local role service_role;
                select public.group_mvp_execute('create',${literal(owner)},'{"name":"signup regression"}'); commit;`));
            assert.equal(group.status, 201);
            const room = group.data.group.id;
            const joined = JSON.parse(stack.query(`begin; set local role service_role;
                select public.group_mvp_execute('join',${literal(other)},jsonb_build_object('invite_code',${literal(group.data.invite_code)})); commit;`));
            assert.equal(joined.status, 201);
            stack.query(`begin; set local role service_role;
                select * from public.set_profile_is_free(${literal(other)},true,60);
                select * from public.set_profile_is_free(${literal(owner)},false,null);
                select * from public.set_profile_is_free(${literal(owner)},true,60); commit;`);
            assert.ok(Number(stack.query(`select count(*) from public.member_free_notifications n join public.member_free_events e on e.id=n.event_id where e.actor_user_id=${literal(owner)}`)) > 0);
            const sent = JSON.parse(stack.query(`begin; set local role service_role;
                select public.chat_send_message(${literal(owner)},${literal(room)},'signup regression',${literal(randomUUID())}); commit;`));
            assert.equal(sent.status, 201);
            assert.equal(sent.data.message.sender.username, legacy ? '名前未設定' : '表示名 😀');
            const history = JSON.parse(stack.query(`begin; set local role service_role;
                select public.chat_list_messages(${literal(other)},${literal(room)},50,null); commit;`));
            assert.equal(history.status, 200);
            assert.ok(Number(stack.query(`select count(*) from public.chat_message_notifications where message_id=${literal(sent.data.message.id)}`)) > 0);

            await t.test('profile privacy: actual roles, membership changes and retained chat history', () => {
                stack.query(readFileSync('supabase/tests/profile_read_permissions.test.sql', 'utf8'));
            });
            await t.test('profile privacy: real PostgREST denies anon and restricts authenticated reads', async () => {
                const anonymous = createClient(cfg.url, cfg.anon, {
                    global: { fetch: isolatedFetch }, auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
                });
                for (const table of ['profiles', 'users']) {
                    const denied = await anonymous.from(table).select('id');
                    assert.equal(denied.error?.code, '42501');
                }
                // The last signup signed this client in as other, who shares owner's room.
                const own = await client.from('profiles').select('id,username,is_free,free_until').eq('id', other).single();
                assert.equal(own.error, null); assert.equal(own.data.id, other);
                const peer = await client.from('profiles').select('id').eq('id', owner);
                assert.equal(peer.error, null);
                assert.equal(peer.data.length, 1);
                assert.equal((await client.from('users').select('id')).error?.code, '42501');
                assert.ok((await client.rpc('chat_list_messages', { p_actor: other, p_room_id: room })).error);
                stack.query(`begin; set local role service_role;
                    select public.group_mvp_execute('leave',${literal(owner)},jsonb_build_object('room_id',${literal(room)})); commit;`);
                const afterLeave = await client.from('profiles').select('id,username,is_free,free_until').eq('id', owner);
                assert.equal(afterLeave.error, null); assert.deepEqual(afterLeave.data, []);
            });

        } finally {
            agent.destroy();
            await stack.stop();
        }
    });
}

test('email confirmation required: SMTP delivery, confirmation, login and profile persistence', { timeout: 180000 }, async t => {
    const stack = createStack(t.signal, { allowSignup: true, requireEmailConfirmation: true });
    const agent = new Agent({ proxyEnv: {} });
    let client, restored, unsubscribe;
    try {
        const cfg = await stack.start();
        const values = new Map();
        const storage = { getItem: async key => values.get(key) ?? null,
            setItem: async (key, value) => { values.set(key, value); }, removeItem: async key => { values.delete(key); } };
        const request = localFetch(cfg, agent, t.signal);
        let failLogout = false;
        const web = loadSource('lib/supabase.web.ts', {
            '@supabase/supabase-js': { createClient: (url, key, options) => createClient(url, key, {
                ...options, global: { fetch: (input, init) => failLogout && new URL(input).pathname === '/auth/v1/logout'
                    ? Promise.resolve(Response.json({ message: 'isolated logout failure' }, { status: 503 })) : request(input, init) },
            }) },
            './auth-storage': { __esModule: true, default: storage }, './auth-url': { scrubAuthCredentialsFromUrl() {} },
        }, { process: { env: {} }, window: {} });
        client = web.createSupabaseClient(cfg.url, cfg.anon);
        const { logoutFlow } = loadSource('lib/logout.web.ts', {
            './supabase': { supabase: client }, './web-logout-flow': { createWebLogoutFlow },
        }, { window: {} });
        unsubscribe = logoutFlow.subscribe(() => {});
        const auth = loadSource('lib/auth.ts', {
            './supabase': { supabase: client }, './display-name': { normalizeDisplayName },
            './logout': { logoutFlow },
        });
        const email = `${randomUUID()}@example.com`, password = 'Isolated-confirmation-password!';
        const result = await auth.signUpUser(email, password, '　確認 😀　');
        assert.equal(result.error, null); assert.ok(result.user);
        const id = result.user.id;
        assert.equal((await client.auth.getSession()).data.session, null);
        assert.equal(stack.query(`select username from public.profiles where id=${literal(id)}`), '確認 😀');
        assert.equal(stack.query(`select email_confirmed_at is null from auth.users where id=${literal(id)}`), 't');
        const denied = await client.auth.signInWithPassword({ email, password });
        assert.equal(denied.error?.code, 'email_not_confirmed'); assert.equal(denied.data.session, null);
        const messageId = await waitFor(async () => {
            const inbox = await stack.readMail();
            return inbox.messages?.find(message => message.To?.some(to => to.Address === email))?.ID;
        }, 'confirmation email delivered to isolated SMTP', t.signal);
        const message = await stack.readMail('/api/v1/message/' + messageId);
        const links = (message.HTML ?? message.Text).match(/https?:\/\/[^"<>\s]+/g) ?? [];
        const link = links.map(value => new URL(value.replaceAll('&amp;', '&')))
            .find(value => value.pathname === '/auth/v1/verify' && value.searchParams.get('type') === 'signup');
        assert.ok(link, 'Confirmation link diagnostic (no tokens): ' + JSON.stringify(links.map(value => {
            const url = new URL(value.replaceAll('&amp;', '&'));
            return { host: url.hostname, path: url.pathname, queryKeys: [...url.searchParams.keys()], type: url.searchParams.get('type') };
        })));
        assert.equal(link.hostname, '127.0.0.1');
        const tokenHash = link.searchParams.get('token'); assert.ok(tokenHash);
        const confirmed = await client.auth.verifyOtp({ type: 'signup', token_hash: tokenHash });
        assert.equal(confirmed.error, null); assert.equal(confirmed.data.user.id, id); assert.ok(confirmed.data.session);
        assert.equal(stack.query(`select email_confirmed_at is not null from auth.users where id=${literal(id)}`), 't');
        assert.equal((await logoutFlow.signOut()).error, null);
        const login = await auth.signInUser(email, password);
        assert.equal(login.error, null); assert.equal(login.session.user.id, id);
        const profile = await client.from('profiles').select('username').eq('id', id).single();
        assert.equal(profile.error, null); assert.equal(profile.data.username, '確認 😀');
        assert.equal(stack.query(`select count(*) from public.profiles where id=${literal(id)}`), '1');
        assert.ok((await client.auth.verifyOtp({ type: 'signup', token_hash: tokenHash })).error, 'Confirmation token must be single-use');
        await t.test('web SDK restores and refreshes its session; logout errors remain errors', async () => {
            restored = web.createSupabaseClient(cfg.url, cfg.anon);
            const persisted = await restored.auth.getSession();
            assert.equal(persisted.error, null); assert.equal(persisted.data.session.user.id, id);
            await logoutFlow.prepareSession(persisted.data.session);
            restored.auth.dispose();
            const key = [...values.keys()].find(key => key.endsWith('-auth-token'));
            assert.ok(key);
            const saved = JSON.parse(values.get(key));
            saved.expires_at = Math.floor(Date.now() / 1000) - 1;
            values.set(key, JSON.stringify(saved));
            const refreshed = await client.auth.getSession();
            assert.equal(refreshed.error, null);
            assert.equal(jwtSessionId(refreshed.data.session.access_token), jwtSessionId(login.session.access_token));
            assert.ok(refreshed.data.session.expires_at > Date.now() / 1000);
            failLogout = true;
            assert.ok((await logoutFlow.signOut()).error);
            assert.equal(logoutFlow.isBlocked(), true);
            // The real SDK clears the local session even when logout returns 503.
            assert.equal((await client.auth.getSession()).data.session, null);
            failLogout = false;
            assert.equal((await logoutFlow.signOut()).error, null);
            assert.equal(logoutFlow.isBlocked(), false);
        });
    } finally {
        unsubscribe?.();
        client?.auth.dispose(); restored?.auth.dispose();
        agent.destroy();
        await stack.stop();
    }
});
