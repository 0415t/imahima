import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';

const dockerfile = readFileSync(new URL('../server/Dockerfile.api', import.meta.url), 'utf8');
const serverLock = JSON.parse(readFileSync(new URL('../server/package-lock.json', import.meta.url), 'utf8'));
const dockerignore = readFileSync(new URL('../.dockerignore', import.meta.url), 'utf8')
  .split(/\r?\n/u).map(line => line.trim()).filter(Boolean);

it('builds the API from the server lockfile with the pinned Node runtime and tsx', () => {
  assert.match(dockerfile, /^FROM node:24\.15\.0-bookworm-slim$/mu);
  assert.match(dockerfile, /COPY(?:\s+--chown=[^\s]+)?\s+server\/package\.json server\/package-lock\.json/);
  assert.match(dockerfile, /npm ci --include=dev/);
  assert.doesNotMatch(dockerfile, /COPY package\.json package-lock\.json/);
});

it('locks patched body-parser and qs transitive versions without adding direct dependencies', () => {
  assert.ok(serverLock.packages['node_modules/body-parser'].version.localeCompare('2.4.0', undefined, { numeric: true }) >= 0);
  assert.ok(serverLock.packages['node_modules/qs'].version.localeCompare('6.16.1', undefined, { numeric: true }) >= 0);
  assert.equal(serverLock.packages[''].dependencies['body-parser'], undefined);
  assert.equal(serverLock.packages[''].dependencies.qs, undefined);
  assert.equal(serverLock.packages[''].overrides, undefined);
});

it('keeps API and CA secrets out of image build instructions', () => {
  const buildInstructions = dockerfile.split(/\r?\n/u)
    .filter(line => /^\s*(?:ARG|ENV|COPY|RUN)\s+/iu.test(line)).join('\n');
  assert.doesNotMatch(buildInstructions, /SUPABASE|DATABASE_URL|DEVICE_RECOVERY_CHALLENGE_SECRET|PUSH_|EXPO_ACCESS_TOKEN|POSTGRES_PASSWORD/u);
});

it('writes the CA at runtime before starting the API package', () => {
  assert.match(dockerfile, /native-login-settings\.mjs write-ca/);
  assert.match(dockerfile, /npm --prefix \/app\/server start/);
  assert.match(dockerfile, /ENV NODE_ENV=production/);
  assert.match(dockerfile, /supabase\/management\/migration-ledger\.json/);
  assert.match(dockerfile, /supabase\/migrations\//);
});

it('excludes local credentials, certificates, runtime worktrees, and dependencies from the build context', () => {
  for (const pattern of ['.git', '.runtime', '.env', '.env.*', '**/.env', '**/.env.*',
    'node_modules', '**/node_modules', 'server/certs/', '*.pem', '*.key', '*.crt', '*.p12', '*.pfx']) {
    assert.ok(dockerignore.includes(pattern), `missing dockerignore pattern: ${pattern}`);
  }
});
