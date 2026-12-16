// C1: a release migrates first, and a failed migration stops it before anything new reaches users.
// Uses the real migrate() on Postgres in memory, and the real API function entry point.
process.env.DB_IN_MEMORY = '1';
process.env.DATA_DIR = '.data/test-c1-release';
delete process.env.DATABASE_URL;

import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

const { closeDb, migrate, withSystem } = await import('../packages/server-kit/db.ts');
const { release } = await import('../infra/cdk/release.ts');
const { handler } = await import('../infra/cdk/lambda/api.ts');

const repo = process.cwd();
const health = async () => {
  const r = await handler({
    version: '2.0', routeKey: '$default', rawPath: '/health', rawQueryString: '', headers: { host: 'api.example' },
    requestContext: { http: { method: 'GET', path: '/health', protocol: 'HTTP/1.1', sourceIp: '127.0.0.1', userAgent: 'test' }, requestId: 'r1', routeKey: '$default', stage: '$default', timeEpoch: Date.now() } as any,
    isBase64Encoded: false,
  } as any, {} as any);
  return r as { statusCode: number; body: string };
};
/** Runs migrate() against a copy of db/migrations, as a new commit would bring them. */
async function migrateFrom(dir: string) {
  process.chdir(dir);
  try { await migrate(); } finally { process.chdir(repo); }
}

let next: string;
before(async () => {
  await migrate(); // the version already running in staging
  next = mkdtempSync(join(tmpdir(), 'c1-'));
  cpSync(join(repo, 'db/migrations'), join(next, 'db/migrations'), { recursive: true });
  // A new commit whose migration fails half way through.
  writeFileSync(join(next, 'db/migrations/999_c1_broken.sql'), 'CREATE TABLE c1_half_done (id int);\nALTER TABLE no_such_table ADD COLUMN x int;\n');
});
after(async () => { rmSync(next, { recursive: true, force: true }); await closeDb(); });

test('C1.AC-2 the running version answers through the API function', async () => {
  const r = await health();
  assert.equal(r.statusCode, 200);
  assert.deepEqual(JSON.parse(r.body), { ok: true });
});

test('C1.AC-2 a failed migration stops the release before deploy, and the old version keeps serving', async () => {
  const steps: string[] = [];
  await assert.rejects(
    release({ env: 'staging', log: () => {}, steps: {
      migrate: async () => { steps.push('migrate'); await migrateFrom(next); },
      deploy: async () => { steps.push('deploy'); },
      health: async () => { steps.push('health'); },
    } }),
    (e: any) => e.step === 'migrate' && e.env === 'staging' && /no_such_table/.test(e.message),
  );
  assert.deepEqual(steps, ['migrate'], 'nothing after the migration ran');
  // The broken file was applied all or nothing, and is not marked as done.
  const left = await withSystem((tx) => tx.q(`SELECT to_regclass('public.c1_half_done') AS t, (SELECT COUNT(*)::int FROM schema_migrations WHERE name = '999_c1_broken.sql') AS n`));
  assert.deepEqual(left[0], { t: null, n: 0 });
  assert.equal((await health()).statusCode, 200);
});

test('C1.AC-2 a good release runs migrate, deploy, then the health check, in that order', async () => {
  const steps: string[] = [];
  const done = await release({ env: 'staging', log: () => {}, steps: {
    migrate: async () => { steps.push('migrate'); await migrate(); },
    deploy: async () => { steps.push('deploy'); },
    health: async () => { steps.push('health'); assert.equal((await health()).statusCode, 200); },
  } });
  assert.deepEqual(steps, ['migrate', 'deploy', 'health']);
  assert.deepEqual(done, { env: 'staging', finished: ['migrate', 'deploy', 'health'] });
});

test('C1.AC-2 a failed deploy is reported as the deploy step, and the health check does not run', async () => {
  const steps: string[] = [];
  await assert.rejects(release({ env: 'production', log: () => {}, steps: {
    migrate: async () => { steps.push('migrate'); },
    deploy: async () => { steps.push('deploy'); throw new Error('stack rolled back'); },
    health: async () => { steps.push('health'); },
  } }), (e: any) => e.step === 'deploy' && e.env === 'production');
  assert.deepEqual(steps, ['migrate', 'deploy']);
});

/** The jobs in the pipeline file, each with its own block of lines. */
function jobs(yaml: string) {
  const body = yaml.slice(yaml.search(/^jobs:\s*$/m));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/^ {2}([a-z][\w-]*):\s*\n((?: {4}.*\n|\s*\n)*)/gm)) out[m[1]] = m[2];
  return out;
}

test('C1.AC-2 the pipeline checks every change, releases staging from main, and production waits for staging and a person', () => {
  const yaml = readFileSync('.github/workflows/ci.yml', 'utf8');
  const j = jobs(yaml);
  assert.ok(j.checks && j.staging && j.production, Object.keys(j).join(', '));
  for (const cmd of ['npm ci', 'npm run typecheck', 'npm test', 'cdk synth']) assert.ok(j.checks.includes(cmd), `checks runs ${cmd}`);
  assert.match(j.staging, /needs:\s*\[?\s*checks/);
  assert.match(j.staging, /if:.*refs\/heads\/main/);
  assert.match(j.staging, /release\.ts staging/);
  assert.match(j.production, /needs:\s*\[?\s*staging/);
  assert.match(j.production, /environment:\s*(\n\s+name:\s*)?production/);
  assert.match(j.production, /release\.ts production/);
  assert.doesNotMatch(j.production, /continue-on-error:\s*true/);
  assert.doesNotMatch(j.staging, /continue-on-error:\s*true/);
});
