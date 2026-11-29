import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stopIssue36Server } from './helpers/issue36-process.mjs';
import { cleanupCustomTimer } from './helpers/custom-timer-cleanup.mjs';

test('timer cleanup destroys agent and stops stack after a nonzero server exit', async () => {
  const calls = [];
  await assert.rejects(cleanupCustomTimer({
    server: { child: {}, done: Promise.resolve({ code: 23 }), ended: true },
    agent: { destroy() { calls.push('agent'); } },
    stack: { async stop() { calls.push('stack'); } },
  }), error => error.code === 'ERR_ASSERTION' && error.actual === 23);
  assert.deepEqual(calls, ['agent', 'stack']);
});

test('timer cleanup preserves a shutdown rejection and still releases resources', async () => {
  const failure = new Error('injected shutdown failure');
  const calls = [];
  await assert.rejects(cleanupCustomTimer({
    server: { child: {}, done: Promise.reject(failure), ended: true },
    agent: { destroy() { calls.push('agent'); } },
    stack: { async stop() { calls.push('stack'); } },
  }), error => error === failure);
  assert.deepEqual(calls, ['agent', 'stack']);
});

test('timer cleanup attempts every stage and retains the original server failure when all stages fail', async () => {
  const agentFailure = new Error('injected agent failure');
  const stackFailure = new Error('injected stack failure');
  const calls = [];
  await assert.rejects(cleanupCustomTimer({
    server: { child: {}, done: Promise.resolve({ code: 23 }), ended: true },
    agent: { destroy() { calls.push('agent'); throw agentFailure; } },
    stack: { async stop() { calls.push('stack'); throw stackFailure; } },
  }), error => error instanceof AggregateError && error.errors.length === 3 &&
    error.errors[0].actual === 23 && error.errors[1] === agentFailure && error.errors[2] === stackFailure);
  assert.deepEqual(calls, ['agent', 'stack']);
});

test('Issue #36 stops Express gracefully while waiting for close', async () => {
  const done = Promise.withResolvers();
  const child = {
    connected: true,
    send(message) {
      assert.deepEqual(message, { type: 'shutdown' });
      done.resolve({ code: 0 });
    },
    kill() { assert.fail('graceful exit must not be force-killed'); },
  };
  assert.deepEqual(await stopIssue36Server(child, done.promise, false), {code:0});
});

test('Issue #36 force-kills a stalled child and waits for close before cleanup', async () => {
  const done = Promise.withResolvers();
  const killed = Promise.withResolvers();
  const child = {
    connected: true,
    send() {},
    kill(signal) {
      assert.equal(signal, 'SIGKILL');
      killed.resolve();
    },
  };
  let cleanupStarted = false;
  const cleanup = stopIssue36Server(child, done.promise, false, 5).then(() => { cleanupStarted = true; });
  await killed.promise;
  assert.equal(cleanupStarted,false);
  done.resolve({code:null,signal:'SIGKILL'});
  await cleanup;
  assert.equal(cleanupStarted,true);
});
