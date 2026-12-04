import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createStack, waitFor } from './helpers/issue36-stack.mjs';
import { loadMigrationLedger } from '../scripts/db/ledger.mjs';
import { transactionBody } from '../verification/issue35/sql-transactions.mjs';
import pg from 'pg';
import { randomUUID } from 'node:crypto';

async function verifyPreferenceHistory(stack) {
  const relay = await stack.openPostgresRelay();
  const client = new pg.Client({ host: '127.0.0.1', port: relay.port, user: 'supabase_admin', database: 'postgres', ssl: false });
  const updater = new pg.Client({ host: '127.0.0.1', port: relay.port, user: 'supabase_admin', database: 'postgres', ssl: false });
  const a = 'a7211111-1111-4111-8111-111111111111', b = 'a7222222-2222-4222-8222-222222222222';
  const c = 'a7233333-3333-4333-8333-333333333333';
  let emittedCount = 0;
  const room = 'a7244444-4444-4444-8444-444444444444';
  const kinds = ['free_end', 'member_free', 'chat_message'];
  const tables = { free_end: 'free_end_notification_claims', member_free: 'member_free_notifications', chat_message: 'chat_message_notifications' };
  const patch = (kind, enabled) => client.query('select public.notification_settings_for_user($1,$2)', [a, JSON.stringify({ [kind]: enabled })]);
  const authorize = async (kind, claim) => (await client.query('select public.authorize_notification_delivery($1,$2,$3) as decision', [kind, claim.id, claim.lease_token])).rows[0].decision.eligible;
  const validLease = async (kind, notice) => {
    const fn = { free_end: 'validate_free_end_notification', member_free: 'validate_member_free_notification', chat_message: 'validate_chat_message_notification' }[kind];
    const row = (await client.query(`select owned,still_valid from public.${fn}($1,$2)`, [notice.id, notice.lease_token])).rows[0];
    assert.deepEqual(row, { owned: true, still_valid: true }, `${kind}: negative case needs a genuinely valid notification`);
  };
  const claim = async kind => {
    const fn = { free_end: 'claim_free_end_notifications', member_free: 'claim_member_free_notifications', chat_message: 'claim_chat_message_notifications' }[kind];
    await client.query(`select * from public.${fn}(100,120,3)`);
  };
  async function emitAll() {
    const sender = emittedCount++ % 2 ? c : b;
    // Separate transactions model actual API calls, including short timers.
    await client.query('select public.set_profile_is_free($1,false,null),public.set_profile_is_free($2,false,null)', [a, b]);
    await client.query('select public.set_profile_is_free($1,false,null)', [c]);
    await client.query('select public.set_profile_is_free($1,true,4)', [a]);
    await client.query('select public.set_profile_is_free($1,true,4)', [sender]);
    const message = randomUUID();
    await client.query('set role service_role');
    let sent;
    try { sent = (await client.query('select public.chat_send_message($1,$2,$3,$4) as result', [sender, room, 'Preference regression', message])).rows[0].result; }
    finally { await client.query('set role postgres'); }
    assert.equal(sent.status, 201, `Synthetic chat emission failed: ${JSON.stringify(sent)}`);
    for (const kind of kinds) await claim(kind);
    const emitted = {
      free_end: (await client.query('select id,lease_token from public.free_end_notification_claims where user_id=$1 and free_until=(select free_until from public.profiles where id=$1)', [a])).rows[0],
      member_free: (await client.query('select n.id,n.lease_token from public.member_free_notifications n join public.member_free_events e on e.id=n.event_id where n.recipient_user_id=$1 and e.actor_user_id=$2 and e.actor_period_id=(select free_period_id from public.profiles where id=$2)', [a, sender])).rows[0],
      chat_message: (await client.query('select n.id,n.lease_token from public.chat_message_notifications n join public.messages m on m.id=n.message_id where n.recipient_user_id=$1 and m.client_message_id=$2', [a, message])).rows[0],
    };
    for (const kind of kinds) assert.ok(emitted[kind], `Missing ${kind} fixture`);
    return emitted;
  }
  try {
    await client.connect(); await client.query('set role postgres');
    await updater.connect(); await updater.query('set role postgres');
    await client.query('insert into public.room_members(room_id,user_id) values($1,$2) on conflict do nothing', [room, c]);
    await client.query('select public.notification_settings_for_user($1,$2)', [a, JSON.stringify({ member_free: true, chat_message: true, free_end: true })]);
    for (const kind of kinds) {
      let emitted = await emitAll();
      await client.query(`update public.${tables[kind]} set status='pending',lease_expires_at=null where id=$1`, [emitted[kind].id]);
      await patch(kind, false);
      for (const other of kinds.filter(k => k !== kind)) assert.equal(await authorize(other, emitted[other]), true, `${kind}: OFF must not suppress ${other}`);
      await patch(kind, true); await claim(kind);
      emitted[kind] = (await client.query(`select id,lease_token from public.${tables[kind]} where id=$1`, [emitted[kind].id])).rows[0];
      await validLease(kind, emitted[kind]);
      assert.equal(await authorize(kind, emitted[kind]), false, `${kind}: pre-OFF work revived without an OFF-time authorization`);
      for (const other of kinds.filter(k => k !== kind)) assert.equal(await authorize(other, emitted[other]), true, `${kind} must not suppress ${other}`);
      await patch(kind, false);
      emitted = await emitAll();
      await patch(kind, true);
      await validLease(kind, emitted[kind]);
      assert.equal(await authorize(kind, emitted[kind]), false, `${kind}: work emitted while OFF revived`);
      emitted = await emitAll();
      assert.equal(await authorize(kind, emitted[kind]), true, `${kind}: fresh post-ON work must still be deliverable`);
      await patch(kind, true);
      assert.equal(await authorize(kind, emitted[kind]), true, `${kind}: writing ON while already ON must not invalidate fresh work`);
      await client.query(`update public.${tables[kind]} set status='failed',lease_expires_at=null where id=$1`, [emitted[kind].id]);
      await patch(kind, false); await patch(kind, true);
      await claim(kind);
      const retry = (await client.query(`select id,lease_token from public.${tables[kind]} where id=$1`, [emitted[kind].id])).rows[0];
      await validLease(kind, retry);
      assert.equal(await authorize(kind, retry), false, `${kind}: retry revived across an OFF interval`);
      // The event is emitted while OFF, but its transaction becomes visible
      // only after ON commits. A scan of the queue at ON would miss this case.
      await patch(kind, false);
      await client.query('begin');
      const late = await emitAll();
      await updater.query('select public.notification_settings_for_user($1,$2)', [a, JSON.stringify({ [kind]: true })]);
      await client.query('commit');
      await validLease(kind, late[kind]);
      assert.equal(await authorize(kind, late[kind]), false, `${kind}: late event commit bypassed the OFF interval`);
    }
    // A reminder's window may open while OFF even if its first claim is
    // inserted after ON. Keep its logical occurrence, not the late poll time.
    await patch('free_end', false);
    await client.query('select public.set_profile_is_free($1,false,null)', [a]);
    await client.query('select public.set_profile_is_free($1,true,4)', [a]);
    await client.query("update public.member_free_events set occurred_at=clock_timestamp()-interval '10 minutes' where actor_user_id=$1 and actor_period_id=(select free_period_id from public.profiles where id=$1)", [a]);
    await patch('free_end', true);
    await claim('free_end');
    const delayed = (await client.query('select id,lease_token from public.free_end_notification_claims where user_id=$1 and free_until=(select free_until from public.profiles where id=$1)', [a])).rows[0];
    await validLease('free_end', delayed);
    assert.equal(await authorize('free_end', delayed), false, 'Late reminder claim revived an OFF-time reminder');
    // Missing event history deliberately fails conservatively for short timers.
    // Use a new, otherwise-valid lease; do not revive a previously cancelled row.
    await patch('free_end', false); await patch('free_end', true);
    await client.query('select public.set_profile_is_free($1,false,null)', [a]);
    await client.query('select public.set_profile_is_free($1,true,4)', [a]);
    await claim('free_end');
    const missing = (await client.query('select id,lease_token from public.free_end_notification_claims where user_id=$1 and free_until=(select free_until from public.profiles where id=$1)', [a])).rows[0];
    await validLease('free_end', missing);
    assert.equal(await authorize('free_end', missing), true, 'Post-ON short timer needs a positive control');
    const removed = await client.query('delete from public.member_free_events where actor_user_id=$1 and actor_period_id=(select free_period_id from public.profiles where id=$1) returning id', [a]);
    assert.equal(removed.rowCount, 1);
    await validLease('free_end', missing);
    assert.equal(await authorize('free_end', missing), false, 'Missing event must not fall back to late claim time');
    const cancelled = (await client.query('select status from public.free_end_notification_claims where id=$1', [missing.id])).rows[0];
    assert.equal(cancelled.status, 'cancelled');
    await patch('free_end', false); await patch('free_end', true);
    await claim('free_end');
    assert.equal(await authorize('free_end', missing), false, 'Missing-history cancellation must never revive');
  } finally {
    await client.query('rollback').catch(() => {});
    await client.end(); await updater.end(); await relay.close();
  }
}

async function verifyConcurrency(stack, signal) {
  const relay = await stack.openPostgresRelay();
  const connections = [];
  try {
    for (let i = 0; i < 3; i++) {
      const client = new pg.Client({ host: '127.0.0.1', port: relay.port, user: 'supabase_admin', database: 'postgres',
        ssl: false, connectionTimeoutMillis: 10000, query_timeout: 15000 });
      connections.push(client); await client.connect();
      await client.query("SET ROLE postgres; SET statement_timeout='15s'");
    }
    const [first, second, observer] = connections;
    const pid = (await second.query('select pg_backend_pid() as pid')).rows[0].pid;
    const blocked = () => waitFor(async () => (await observer.query(`select coalesce((select wait_event_type='Lock' from pg_stat_activity where pid=${pid}),false) as blocked`)).rows[0].blocked,
      'second transaction waits for the first row decision', signal);
    const a = 'a7211111-1111-4111-8111-111111111111';
    const patch = (client, value, actor = a) => client.query('select public.notification_settings_for_user($1,$2::jsonb) as settings', [actor, JSON.stringify(value)]);
    // Race the first INSERT too: neither independent key may be lost when
    // both requests saw an unset user before the first transaction commits.
    const unset = 'a7233333-3333-4333-8333-333333333333';
    assert.equal((await observer.query('select count(*)::int as n from notification_settings_private.settings where user_id=$1', [unset])).rows[0].n, 0);
    await first.query('begin'); await patch(first, { member_free: false }, unset);
    const inserting = patch(second, { chat_message: false }, unset); inserting.catch(() => {});
    await blocked(); await first.query('commit'); await inserting;
    assert.deepEqual((await first.query('select public.notification_settings_for_user($1) as settings', [unset])).rows[0].settings,
      { member_free: false, chat_message: false, free_end: true });
    await patch(first, { member_free: true, chat_message: true, free_end: true });
    await first.query('begin'); await patch(first, { member_free: false });
    let pending = patch(second, { chat_message: false }); pending.catch(() => {});
    await blocked(); await first.query('commit'); await pending;
    let settings = (await first.query('select public.notification_settings_for_user($1) as settings', [a])).rows[0].settings;
    assert.deepEqual(settings, { member_free: false, chat_message: false, free_end: true });
    await first.query('begin'); await patch(first, { member_free: true });
    pending = patch(second, { member_free: false }); pending.catch(() => {});
    await blocked(); await first.query('commit'); await pending;
    settings = (await first.query('select public.notification_settings_for_user($1) as settings', [a])).rows[0].settings;
    assert.equal(settings.member_free, false);

    // Real valid free-end claim; no device token, provider or shared DB involved.
    stack.query(`select public.set_profile_is_free('${a}',false,null);`);
    stack.query(`select public.set_profile_is_free('${a}',true,4);
      insert into public.free_end_notification_claims(user_id,free_until,status,lease_token,lease_expires_at)
      select id,free_until,'processing',gen_random_uuid(),clock_timestamp()+interval '5 minutes'
      from public.profiles where id='${a}';`);
    let claim = JSON.parse(stack.query(`select jsonb_build_object('id',id,'lease',lease_token) from public.free_end_notification_claims where user_id='${a}' and free_until=(select free_until from public.profiles where id='${a}')`));
    const authorize = client => client.query("select public.authorize_notification_delivery('free_end',$1,$2) as decision", [claim.id, claim.lease]);
    // OFF commits first: an in-flight authorization must observe it and cancel.
    await first.query('begin'); await patch(first, { free_end: false });
    pending = authorize(second); pending.catch(() => {});
    await blocked(); await first.query('commit');
    assert.equal((await pending).rows[0].decision.eligible, false);
    await patch(first, { free_end: true });
    assert.equal((await authorize(second)).rows[0].decision.eligible, false);
    // Authorization commits first: it may succeed; the next decision sees OFF.
    // A cancelled old row must not be manually revived to test positive delivery.
    await observer.query('select public.set_profile_is_free($1,false,null)', [a]);
    await observer.query('select public.set_profile_is_free($1,true,4)', [a]);
    await observer.query('select * from public.claim_free_end_notifications(100,120,3)');
    claim = (await observer.query('select id,lease_token as lease from public.free_end_notification_claims where user_id=$1 and free_until=(select free_until from public.profiles where id=$1)', [a])).rows[0];
    await first.query('begin');
    assert.equal((await authorize(first)).rows[0].decision.eligible, true);
    pending = patch(second, { free_end: false }); pending.catch(() => {});
    await blocked(); await first.query('commit'); await pending;
    assert.equal((await authorize(second)).rows[0].decision.eligible, false);
  } finally {
    for (const client of connections) { await client.query('rollback').catch(() => {}); await client.end(); }
    await relay.close();
  }
}

// Full ledger on a random, local Docker network. No environment DB URLs are used.
for (const upgrade of [false, true]) {
  test(`Issue 72: ${upgrade ? '41-migration populated upgrade' : 'fresh rebuild'}`, { timeout: 600000 }, async t => {
    const stack = createStack(t.signal, { migrationThrough: upgrade ? '20261212000000' : undefined });
    try {
      await stack.start();
      const a = 'a7211111-1111-4111-8111-111111111111';
      const b = 'a7222222-2222-4222-8222-222222222222';
      const c = 'a7233333-3333-4333-8333-333333333333';
      stack.query(`insert into auth.users(id,raw_user_meta_data) values
        ('${a}','{"username":"Creator"}'),('${b}','{"username":"Member"}'),('${c}','{"username":"Other"}');
        insert into public.rooms(id,room_name,room_key,mvp_created_by,mvp_managed) values
        ('a7244444-4444-4444-8444-444444444444',repeat('L',100),'OldAb2','${a}',true);
        insert into public.room_members(room_id,user_id) values
        ('a7244444-4444-4444-8444-444444444444','${a}'),('a7244444-4444-4444-8444-444444444444','${b}');`);
      if (upgrade) {
        for (const m of loadMigrationLedger().filter(m => m.version > '20261212000000')) {
          stack.query('begin; set local role postgres;\n' + transactionBody(m.sql) + '\ncommit;');
        }
      }
      await t.test('group authorization, legacy data, Unicode limits and accurate paged counts', () => {
        stack.query(readFileSync('supabase/tests/issue72_groups.test.sql', 'utf8'));
      });
      await t.test('three preferences gate and permanently cancel real notification leases', () => {
        stack.query(readFileSync('supabase/tests/issue72_notification_settings.test.sql', 'utf8'));
      });
      await t.test('concurrent partial updates and OFF/authorization order', () => verifyConcurrency(stack, t.signal));
      await t.test('OFF intervals survive worker downtime, retries and independent re-enables', () => verifyPreferenceHistory(stack));
      await t.test('existing DB rate limiter allows 30 per 60-second user window independently', () => {
        stack.query(`DO $$ DECLARE k text:=repeat('a',64); other_key text:=repeat('b',64); BEGIN
          FOR i IN 1..30 LOOP
            ASSERT public.group_mvp_consume_rate(k,30), 'first 30 should pass';
          END LOOP;
          ASSERT NOT public.group_mvp_consume_rate(k,30), '31st should fail';
          ASSERT public.group_mvp_consume_rate(other_key,30), 'other key must remain independent';
          UPDATE public.group_mvp_rate_limits SET window_start=clock_timestamp()-interval '61 seconds' WHERE key_hash=k;
          ASSERT public.group_mvp_consume_rate(k,30), 'new window should pass';
        END $$;`);
      });
    } finally { await stack.stop(); }
  });
}
