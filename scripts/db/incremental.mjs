import {readFileSync} from 'node:fs';
import {X509Certificate} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import pg from 'pg';
import {loadIncrementalPlan,runIncremental,validateHostedTarget} from './incremental-core.mjs';
import {requireCondition as require, requireSafePgOptions,safeFailure} from './provision-core.mjs';

export async function main(args = process.argv.slice(2), env = process.env) {
  const [mode, ...rest] = args;
  require(['preflight','apply','audit'].includes(mode), 'INVALID_MODE');
  requireSafePgOptions(env);
  require(env.NODE_TLS_REJECT_UNAUTHORIZED !== '0' && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'TLS_OVERRIDE_FORBIDDEN');
  const options = {};
  for (let i=0; i<rest.length; i+=2) {
    require(['--target','--project-ref','--plan'].includes(rest[i]) && !options[rest[i]] &&
      typeof rest[i+1] === 'string' && !rest[i+1].startsWith('--'), 'INVALID_ARGUMENTS');
    options[rest[i]] = rest[i+1];
  }
  require(options['--target'] && options['--project-ref'] && options['--plan'], 'EXPLICIT_TARGET_AND_PLAN_REQUIRED');
  const target = validateHostedTarget(JSON.parse(readFileSync(options['--target'],'utf8')), options['--project-ref']);
  const loaded = loadIncrementalPlan(options['--plan']);
  require(typeof env.IMAHIMA_PROVISION_DB_PASSWORD === 'string' && env.IMAHIMA_PROVISION_DB_PASSWORD.length >= 8,
    'DEDICATED_DB_PASSWORD_REQUIRED');
  const {caFile, ...database} = target.database;
  const ca = readFileSync(caFile,'utf8');
  const cert = new X509Certificate(ca);
  require(cert.ca && Date.parse(cert.validFrom) <= Date.now() && Date.parse(cert.validTo) > Date.now(), 'INVALID_CA_CERTIFICATE');
  const client = new pg.Client({...database, password: env.IMAHIMA_PROVISION_DB_PASSWORD,
    ssl: {ca, rejectUnauthorized: true, servername: database.host},
    options: '-c default_transaction_read_only=on',
    connectionTimeoutMillis: 10000, query_timeout: 75000, application_name: 'imahima-incremental-migration'});
  client.on('error', () => {});
  try {
    await client.connect();
    return await runIncremental(client, {mode, target, loaded});
  } finally { await client.end().catch(() => {}); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { process.stdout.write(JSON.stringify(await main())+'\n'); }
  catch (error) {
    // Never print pg error.message/detail/query, SQL payloads, DSNs or credentials.
    process.stderr.write(JSON.stringify({...safeFailure(error), next: 'inspect_with_preflight_before_retry'})+'\n');
    process.exitCode = 1;
  }
}
