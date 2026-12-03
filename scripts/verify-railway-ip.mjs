import { request, Agent } from 'node:https';
import { connect } from 'node:http2';
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { pathToFileURL } from 'node:url';

const origin = 'https://dynamic-trust-production-98aaf997.up.railway.app';
const auditPath = '/api/_ip-audit';
const recoveryPath = '/api/device-recovery/recovery/challenge';
const ensure = (condition, code) => { if (!condition) throw Error(code); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// Only locally constructed names and booleans may reach diagnostic output.
// Never attach the response, IPs, headers, tokens, or comparison tags.
const observationDiagnostics = new WeakMap();
function checkObservation(code, caseName, checks) {
  if (Object.values(checks).every(Boolean)) return;
  const error = Error(code);
  observationDiagnostics.set(error, { case: caseName, checks });
  throw error;
}

// Direct HTTPS only, no redirects, URL/CLI credentials, proxy env, or verbose errors.
export function transport(token, family, protocol = 'h1', drivers = { request, connect }) {
  // A probe after switching Wi-Fi/mobile must establish a fresh connection.
  const agent = new Agent({ proxyEnv: {}, keepAlive: false });
  return { close: () => agent.destroy(), send: (path, body, extra = []) => new Promise((resolve, reject) => {
    ensure([auditPath, recoveryPath].includes(path), 'FORBIDDEN_PROBE_PATH');
    const headers = ['Host', new URL(origin).host, 'Content-Type', 'application/json', 'User-Agent', 'imahima-ip-audit'];
    if (path === auditPath) headers.push('X-Imahima-Audit-Token', token);
    headers.push(...extra);
    if (protocol === 'h2') {
      const session = drivers.connect(origin, { family, rejectUnauthorized: true });
      const fail = () => { session.destroy(); reject(Error('HTTPS_REQUEST_FAILED')); };
      session.on('error', fail);
      const fields = { ':method': 'POST', ':path': path };
      for (let i = 0; i < headers.length; i += 2) {
        const name = headers[i].toLowerCase();
        fields[name] = fields[name] === undefined ? headers[i + 1] : [].concat(fields[name], headers[i + 1]);
      }
      const stream = session.request(fields);
      let status, retryAfter, text = '';
      const timer = setTimeout(fail, 10_000);
      stream.on('response', reply => { status = reply[':status']; retryAfter = reply['retry-after']; });
      stream.setEncoding('utf8');
      stream.on('data', chunk => { text += chunk; if (text.length > 8192) fail(); });
      stream.on('error', fail);
      stream.on('close', () => { clearTimeout(timer); session.destroy(); reject(Error('RESPONSE_CLOSED')); });
      stream.on('end', () => {
        let parsed; try { parsed = JSON.parse(text); } catch { parsed = {}; }
        resolve({ status, body: parsed, retryAfter });
      });
      stream.end(JSON.stringify(body));
      return;
    }
    const req = drivers.request(new URL(path, origin), { method: 'POST', headers, agent, family,
      rejectUnauthorized: true, signal: AbortSignal.timeout(10_000) }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => {
        text += chunk;
        if (text.length > 8192) { res.destroy(); reject(Error('RESPONSE_TOO_LARGE')); }
      });
      res.on('error', () => reject(Error('RESPONSE_FAILED')));
      res.on('end', () => {
        let parsed;
        try { parsed = JSON.parse(text); } catch { parsed = {}; }
        resolve({ status: res.statusCode, body: parsed, retryAfter: res.headers['retry-after'] });
      });
    });
    req.on('error', () => reject(Error('HTTPS_REQUEST_FAILED')));
    req.end(JSON.stringify(body));
  }) };
}

export async function observe(send, expectedIp, active) {
  const cases = [
    ['baseline', [], undefined],
    ['forged-ipv4', ['X-Real-IP', '203.0.113.7'], '203.0.113.7'],
    ['forged-ipv6', ['X-Real-IP', '2001:db8::7'], '2001:db8::7'],
    ['mixed-case', ['x-ReAl-Ip', '203.0.113.7'], '203.0.113.7'],
    ['duplicate-headers', ['X-Real-IP', '203.0.113.7', 'x-real-ip', '198.51.100.8'], '203.0.113.7'],
    ['comma-list', ['X-Real-IP', '203.0.113.7, 198.51.100.8'], '203.0.113.7'],
    ['malformed-ip', ['X-Real-IP', 'not-an-ip'], undefined],
    ['other-forwarding-headers', ['X-Forwarded-For', '203.0.113.7', 'Forwarded', 'for=203.0.113.7',
      'CF-Connecting-IP', '203.0.113.7', 'X-Forwarded-Proto', 'http'], '203.0.113.7'],
  ];
  let baseline;
  let rejected = 0;
  for (const [caseName, headers, sentIp] of cases) {
    const result = await send(auditPath, { expectedIp, ...(sentIp ? { sentIp } : {}) }, headers);
    // Edge refusal is recorded separately; it is never proof of overwrite.
    if ([400, 403, 431].includes(result.status) && headers.length) { rejected++; continue; }
    checkObservation('OBSERVATION_UNAVAILABLE', caseName, { responseOk: result.status === 200 });
    const row = result.body;
    checkObservation('HEADER_SAFETY_CHECK_FAILED', caseName, {
      activeMatches: row.active === active,
      singleHeader: row.headerOccurrences === 1,
      validIp: row.headerFamily > 0,
      expectedMatch: Boolean(row.expectedMatch),
      candidateMatch: Boolean(row.candidateMatch),
      sentIpNotAccepted: row.sentMatch !== true,
    });
    if (active) checkObservation('ACTIVE_POLICY_MISMATCH', caseName, {
      selectedMatch: Boolean(row.selectedMatch), selectedTagMatches: row.selectedTag === row.sourceTag,
    });
    if (baseline) checkObservation('SOURCE_OR_INSTANCE_CHANGED', caseName, {
      sameInstance: row.instance === baseline.instance, sameSource: row.sourceTag === baseline.sourceTag,
    });
    else baseline = row;
  }
  ensure(baseline, 'NO_BASELINE');
  return { baseline, rejected };
}

// Actual recovery route; the invalid keyVersion is checked AFTER its in-memory
// source/pair limits and BEFORE any pool.connect/query. Regression-tested locally.
export async function rateCase(send, expectedIp, kind, wait = sleep) {
  ensure(['pair', 'source'].includes(kind), 'INVALID_RATE_CASE');
  await wait(65_000); // no prior case's counters survive this quiet period
  const inspect = async () => {
    const r = await send(auditPath, { expectedIp });
    ensure(r.status === 200 && r.body.active && r.body.expectedMatch && r.body.selectedMatch,
      'RATE_REQUIRES_VERIFIED_ACTIVE_POLICY');
    return r.body;
  };
  let start = await inspect();
  if (start.windowRemainingMs < 45_000) { await wait(start.windowRemainingMs + 1000); start = await inspect(); }
  ensure(Date.parse(start.expiresAt) - Date.now() > 120_000, 'AUDIT_EXPIRY_TOO_CLOSE');
  const installation = randomUUID();
  const maximum = kind === 'pair' ? 30 : 60;
  for (let i = 0; i <= maximum; i++) {
    const r = await send(recoveryPath, { installationId: kind === 'pair' ? installation : randomUUID(), keyVersion: 'invalid' });
    ensure(r.status === (i < maximum ? 400 : 429), 'RATE_BOUNDARY_NOT_CONFIRMED');
    if (i === maximum) ensure(r.retryAfter === '60', 'RATE_RETRY_AFTER_MISSING');
  }
  const spoof = await send(recoveryPath, { installationId: kind === 'pair' ? installation : randomUUID(), keyVersion: 'invalid' },
    ['X-Real-IP', '203.0.113.7', 'X-Forwarded-For', '198.51.100.8']);
  ensure(spoof.status === 429, 'SPOOF_BYPASSED_RATE_LIMIT');
  const finish = await inspect();
  ensure(finish.instance === start.instance && finish.window === start.window && finish.sourceTag === start.sourceTag,
    'RATE_WINDOW_OR_INSTANCE_CHANGED_INCONCLUSIVE');
  return { installation, baseline: finish };
}

/** @param {string[]} args @param {Record<string, string | undefined>} env */
export async function main(args = process.argv.slice(2), env = process.env) {
  const [mode, familyText, policy, protocol = 'h1'] = args;
  ensure([3, 4].includes(args.length) && ['h1', 'h2'].includes(protocol) && ['observe', 'pair', 'source'].includes(mode) && ['4', '6'].includes(familyText) &&
    ['off', 'on'].includes(policy) && (mode === 'observe' || policy === 'on'), 'INVALID_ARGUMENTS');
  ensure(env.NODE_TLS_REJECT_UNAUTHORIZED !== '0' && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'TLS_OVERRIDE_FORBIDDEN');
  ensure(/^[a-f0-9]{64}$/.test(env.IP_AUDIT_TOKEN ?? ''), 'AUDIT_TOKEN_REQUIRED');
  const a = env.IP_AUDIT_EXPECTED_IP_A, b = env.IP_AUDIT_EXPECTED_IP_B;
  ensure(isIP(a ?? '') === Number(familyText) && isIP(b ?? '') === Number(familyText) && a !== b, 'TWO_DISTINCT_EXPECTED_IPS_REQUIRED');
  const io = transport(env.IP_AUDIT_TOKEN, Number(familyText), protocol);
  const terminal = createInterface({ input: stdin, output: stdout });
  try {
    await terminal.question('回線Aで準備できたらEnter（IPや秘密値は入力しない）: ');
    if (mode === 'observe') {
      const first = await observe(io.send, a, policy === 'on');
      await terminal.question('同じ端末を回線Bへ切り替えてEnter: ');
      const second = await observe(io.send, b, policy === 'on');
      ensure(first.baseline.instance === second.baseline.instance && first.baseline.sourceTag !== second.baseline.sourceTag,
        'NETWORK_SEPARATION_NOT_CONFIRMED');
      return { status: first.rejected + second.rejected ? 'incomplete' : 'passed', mode, family: Number(familyText), protocol, distinctNetworks: true,
        edgeRefusals: first.rejected + second.rejected };
    }
    stdout.write('65秒以上の静穏期間後に試験します。他の試験を並行実行しないでください。\n');
    const result = await rateCase(io.send, a, mode);
    await terminal.question('回線Aは制限済み。同じ端末を回線Bへ切り替えて直ちにEnter: ');
    const snapshot = await io.send(auditPath, { expectedIp: b });
    ensure(snapshot.status === 200 && snapshot.body.active && snapshot.body.expectedMatch && snapshot.body.selectedMatch &&
      snapshot.body.instance === result.baseline.instance && snapshot.body.window === result.baseline.window &&
      snapshot.body.sourceTag !== result.baseline.sourceTag, 'NETWORK_OR_WINDOW_CHECK_INCONCLUSIVE');
    const other = await io.send(recoveryPath, { installationId: result.installation, keyVersion: 'invalid' });
    ensure(other.status === 400, 'OTHER_NETWORK_RATE_NOT_INDEPENDENT');
    const afterOther = await io.send(auditPath, { expectedIp: b });
    ensure(afterOther.status === 200 && afterOther.body.instance === result.baseline.instance &&
      afterOther.body.window === result.baseline.window, 'NETWORK_WINDOW_CHANGED_INCONCLUSIVE');
    await terminal.question('回線Aへ戻してEnter。続いて65秒待機して解除を確認します: ');
    await sleep(65_000);
    const afterQuiet = await io.send(auditPath, { expectedIp: a });
    ensure(afterQuiet.status === 200 && afterQuiet.body.expectedMatch && afterQuiet.body.selectedMatch &&
      afterQuiet.body.instance === result.baseline.instance, 'RESET_SOURCE_OR_INSTANCE_CHANGED');
    const reset = await io.send(recoveryPath, { installationId: result.installation, keyVersion: 'invalid' });
    ensure(reset.status === 400, 'RATE_RESET_NOT_CONFIRMED');
    return { status: 'passed', mode, boundary: true, spoofDenied: true, distinctNetworks: true, networkAReset: true };
  } finally { terminal.close(); io.close(); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().then(result => { stdout.write(JSON.stringify(result) + '\n'); if (result.status !== 'passed') process.exitCode = 2; }, error => {
    const code = /^[A-Z_]+$/.test(error?.message ?? '') ? error.message : 'IP_AUDIT_CHECK_FAILED_STOP';
    process.stderr.write(JSON.stringify({ status: 'failed', code, ...observationDiagnostics.get(error) }) + '\n'); process.exitCode = 1;
  });
}
