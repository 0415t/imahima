import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// Called only by test-db after it has verified ownership and isolation of this container.
export async function verifyCustomTimerConcurrency({ id, endpoint, env, query }) {
  const actor = 'a9100000-0000-4000-8000-000000000002';
  const claim = 'a9100000-0000-4000-8000-000000000003';
  const workers = [];
  function start(name, sql, open = false) {
    const child = spawn('docker', ['--host', endpoint, 'exec', '-i', '--env', `PGAPPNAME=${name}`,
      '--env', 'PGOPTIONS=-c statement_timeout=15000 -c lock_timeout=10000',
      id, 'psql', '-X', '-w', '-A', '-t', '-h', '/var/run/postgresql', '-U', 'postgres',
      '-d', 'imahima_ci', '-v', 'ON_ERROR_STOP=1'], { env, windowsHide: true });
    const worker = { child, stdout: '', stderr: '', done: null };
    worker.done = new Promise((resolve, reject) => {
      child.on('error', reject);
      child.stdout.on('data', bytes => { worker.stdout += bytes.toString(); });
      child.stderr.on('data', bytes => { worker.stderr += bytes.toString(); });
      child.on('close', code => resolve({ code, stdout: worker.stdout, stderr: worker.stderr }));
    });
    // Attach rejection handling immediately while barriers are being awaited.
    worker.done.catch(() => {});
    workers.push(worker);
    if (open) child.stdin.write(sql); else child.stdin.end(sql);
    return worker;
  }
  async function until(check, message) {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (check()) return;
      await delay(30);
    }
    throw new Error(message);
  }
  async function lock() {
    const locker = start('custom_timer_locker', `begin;
      select id from public.profiles where id='${actor}' for update;
      select 'TIMER_LOCKED';
    `, true);
    await until(() => locker.stdout.includes('TIMER_LOCKED'), 'Timer lock barrier not reached');
    return locker;
  }
  async function waitBlocked(count) {
    await until(() => query(`select count(*) from pg_stat_activity
      where application_name in ('custom_timer_a','custom_timer_b') and wait_event_type='Lock'`) === String(count),
    'Expected timer callers did not wait for the row lock');
  }
  const normal = `select * from public.extend_profile_is_free('${actor}');`;
  const notified = `select * from public.extend_profile_is_free_from_notification('${actor}','${claim}');`;
  const service = sql => `set role service_role; ${sql}`;
  const results = [];
  try {
    query(`insert into auth.users(id) values('${actor}');
      insert into public.profiles(id,username) values('${actor}','timer concurrency');`);
    for (const [name, calls] of [
      ['normal/normal', [normal, normal]],
      ['normal/notification', [normal, notified]],
      ['notification/notification', [notified, notified]],
    ]) {
      query(`delete from public.free_end_notification_claims where user_id='${actor}';
        update public.profiles set is_free=true,free_until=clock_timestamp()+interval '23 hours 15 minutes' where id='${actor}';
        insert into public.free_end_notification_claims(id,user_id,free_until,status)
          select '${claim}',id,free_until,'sent' from public.profiles where id='${actor}';`);
      const before = query(`select free_until from public.profiles where id='${actor}'`);
      const beforeClaim = query(`select to_jsonb(c) from public.free_end_notification_claims c where id='${claim}'`);
      const beforeEvents = query('select count(*) from public.member_free_events');
      const locker = await lock();
      const a = start('custom_timer_a', service(calls[0]));
      const b = start('custom_timer_b', service(calls[1]));
      await waitBlocked(2);
      locker.child.stdin.end('commit;\n');
      assert.equal((await locker.done).code, 0);
      const done = await Promise.all([a.done, b.done]);
      assert.equal(done.filter(result => result.code === 0).length, 1, `${name}: only one extension may succeed`);
      assert.match(done.find(result => result.code !== 0).stderr,
        /remaining time would exceed 24 hours|free_until has changed since notification/);
      assert.equal(query(`select free_until='${before}'::timestamptz+interval '30 minutes'
        and free_until<=clock_timestamp()+interval '24 hours' from public.profiles where id='${actor}'`), 't');
      assert.equal(query(`select to_jsonb(c) from public.free_end_notification_claims c where id='${claim}'`), beforeClaim);
      assert.equal(query('select count(*) from public.member_free_events'), beforeEvents);
      results.push({ name, status: 'passed' });
    }
    for (const [name, call] of [['normal', normal], ['notification', notified]]) {
      // Hold the profile lock until its timer expires. The waiter must use post-lock time.
      query(`delete from public.free_end_notification_claims where user_id='${actor}';
        update public.profiles set is_free=true,free_until=clock_timestamp()+interval '2 seconds' where id='${actor}';
        insert into public.free_end_notification_claims(id,user_id,free_until,status)
          select '${claim}',id,free_until,'sent' from public.profiles where id='${actor}';`);
      const before = query(`select to_jsonb(p) from public.profiles p where id='${actor}'`);
      const beforeClaim = query(`select to_jsonb(c) from public.free_end_notification_claims c where id='${claim}'`);
      const locker = await lock();
      const waiter = start('custom_timer_a', service(call));
      await waitBlocked(1);
      await until(() => query(`select free_until<=clock_timestamp() from public.profiles where id='${actor}'`) === 't',
        'Timer did not expire while waiter was blocked');
      locker.child.stdin.end('commit;\n');
      assert.equal((await locker.done).code, 0);
      const done = await waiter.done;
      assert.notEqual(done.code, 0);
      assert.match(done.stderr, /not in an active timed free state/);
      assert.equal(query(`select to_jsonb(p) from public.profiles p where id='${actor}'`), before);
      assert.equal(query(`select to_jsonb(c) from public.free_end_notification_claims c where id='${claim}'`), beforeClaim);
      results.push({ name: `${name}: expired during lock wait`, status: 'passed' });
    }
    return results;
  } finally {
    for (const worker of workers) worker.child.stdin.end();
    await Promise.allSettled(workers.map(worker => worker.done));
    // Parent runner also removes its owned, network-isolated container on failure.
    query(`delete from auth.users where id='${actor}'`);
  }
}
