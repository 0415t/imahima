import { appendFileSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const IOS_AFFECTED_ROOT_FILES = new Set([
  '.node-version',
  'app.config.js',
  'app.json',
  'eas.json',
  'expo-env.d.ts',
  '.github/workflows/ci.yml',
  '.github/workflows/ios-native.yml',
  'package-lock.json',
  'package.json',
  'scripts/mobile-build-config.cjs',
  'tsconfig.json',
]);

const IOS_AFFECTED_PREFIXES = [
  'app/',
  'assets/',
  'babel.config.',
  'components/',
  'constants/',
  'hooks/',
  'ios/',
  'lib/',
  'metro.config.',
  'modules/device-key/',
  'patches/',
  'plugins/',
  'scripts/ci/',
  'tests/ci/',
  'verification/mobile-build/',
];

export function isIosAffected(path) {
  const normalizedPath = path.replaceAll('\\', '/').replace(/^\.\//, '').toLowerCase();
  if (IOS_AFFECTED_ROOT_FILES.has(normalizedPath)) return true;

  return IOS_AFFECTED_PREFIXES.some((prefix) => normalizedPath.startsWith(prefix));
}

function isCommitSha(value) {
  return typeof value === 'string' && /^[0-9a-f]{40}$/i.test(value);
}

export function resolveIosAffected({ eventName, refName, eventPayload, getChangedPaths }) {
  if (eventName === 'workflow_dispatch') {
    if (typeof refName !== 'string' || refName.length === 0) {
      throw new Error('workflow_dispatch event must include a ref name');
    }
    return refName !== 'main';
  }
  if (eventName === 'merge_group') return true;
  if (eventName !== 'pull_request') {
    throw new Error(`unsupported event: ${eventName || 'missing'}`);
  }

  const baseSha = eventPayload?.pull_request?.base?.sha;
  const headSha = eventPayload?.pull_request?.head?.sha;
  if (!isCommitSha(baseSha) || !isCommitSha(headSha)) {
    throw new Error('pull_request event must include valid base and head commit SHAs');
  }
  if (typeof getChangedPaths !== 'function') {
    throw new Error('changed-file detector is unavailable');
  }

  const changedPaths = getChangedPaths(`${baseSha}...${headSha}`);
  if (!Array.isArray(changedPaths) || changedPaths.some((path) => typeof path !== 'string')) {
    throw new Error('changed-file detector returned invalid data');
  }

  return changedPaths.some(isIosAffected);
}

function readEventPayload(path) {
  if (!path) throw new Error('GITHUB_EVENT_PATH is required');
  return JSON.parse(readFileSync(path, 'utf8'));
}

function main() {
  const eventName = process.env.GITHUB_EVENT_NAME;
  const refName = process.env.GITHUB_REF_NAME;
  const eventPayload = readEventPayload(process.env.GITHUB_EVENT_PATH);
  const affected = resolveIosAffected({
    eventName,
    refName,
    eventPayload,
    getChangedPaths: (range) => execFileSync('git', ['diff', '--name-only', range], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).split(/\r?\n/).filter(Boolean),
  });

  const outputPath = process.env.GITHUB_OUTPUT;
  if (!outputPath) throw new Error('GITHUB_OUTPUT is required');
  appendFileSync(outputPath, `run_ios=${affected}\n`, 'utf8');
  if (eventName === 'workflow_dispatch' && refName === 'main') {
    console.log('Manual dispatch on main skipped to avoid affecting Railway Wait for CI. Select a PR branch to run iOS validation.');
  }
  console.log(`iOS native validation required: ${affected}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
