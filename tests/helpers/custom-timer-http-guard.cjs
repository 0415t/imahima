// Preload for the production server in the isolated timer integration test.
// No HTTP or RPC mocks: permit only the owned Supabase gateway and PG relay.
const assert = require('node:assert/strict');
const { Server } = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const gateway = new URL(process.env.SUPABASE_URL);
const postgres = new URL(process.env.DEVICE_VERIFIER_DATABASE_URL);
assert.equal(gateway.hostname, '127.0.0.1');
assert.equal(gateway.protocol, 'http:');
assert.equal(postgres.hostname, '127.0.0.1');
assert.equal(process.env.HOST, '127.0.0.1');
for (const key of ['FREE_END_NOTIFICATIONS_ENABLED', 'MEMBER_FREE_NOTIFICATIONS_ENABLED', 'CHAT_MESSAGE_NOTIFICATIONS_ENABLED']) {
  assert.equal(process.env[key], 'false');
}
const ports = new Set([Number(gateway.port), Number(postgres.port)]);
const tmp = path.join(os.tmpdir(), `tsx-${process.geteuid?.() ?? os.userInfo().username}`, `${process.ppid}.pipe`);
const tsxPipe = process.platform === 'win32' ? `\\\\?\\pipe\\${tmp}` : tmp;
let blocked = 0;
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  const pipe = typeof options === 'object' && options !== null ? options.path
    : typeof options === 'string' && !/^\d+$/.test(options) ? options : undefined;
  // tsx treats its optional loader IPC failure as nonfatal, as in the existing guard.
  if (pipe === tsxPipe) throw new Error('TIMER_LOADER_IPC_BLOCKED');
  const host = typeof options === 'object' && options !== null ? options.host : args[1];
  const port = typeof options === 'object' && options !== null ? options.port : options;
  if (pipe != null || host !== '127.0.0.1' || !ports.has(Number(port))) {
    blocked++;
    throw new Error('TIMER_OUTBOUND_BLOCKED');
  }
  return connect.apply(this, args);
};
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.origin !== gateway.origin || !/^\/(auth|rest)\/v1\//.test(url.pathname)) {
    blocked++;
    throw new Error('TIMER_OUTBOUND_BLOCKED');
  }
  return realFetch(input, { ...init, redirect: 'error' });
};
const emit = Server.prototype.emit;
Server.prototype.emit = function (event, ...args) {
  if (event === 'listening') {
    assert.equal(this.address().address, '127.0.0.1');
    process.send?.({ type: 'express-bound', port: this.address().port });
  }
  return emit.call(this, event, ...args);
};
const shutdown = () => { if (!process.emit('SIGTERM')) process.exit(0); };
process.on('disconnect', shutdown);
process.on('message', message => {
  if (message.type === 'shutdown') shutdown();
  if (message.type === 'guard-status') process.send?.({ type: 'guard-status', blocked });
});
assert.throws(() => new net.Socket().connect(443, '203.0.113.1'), /TIMER_OUTBOUND_BLOCKED/);
assert.throws(() => new net.Socket().connect(1, '127.0.0.1'), /TIMER_OUTBOUND_BLOCKED/);
assert.throws(() => new net.Socket().connect({ path: tmp + '.other' }), /TIMER_OUTBOUND_BLOCKED/);
blocked = 0;
process.send?.({ type: 'guard-ready' });
