// Recovery rehearsal for C1 AC-3 (RPO 5 minutes, RTO 4 hours). Steps and the log: infra/cdk/RECOVERY.md.
// Uses the AWS CLI with the caller's credentials. Staging by default; never run against production.
//
//   npm run c1:rehearse -- --mark                 write a mark into the staging database
//   npm run c1:rehearse -- --restore              restore staging to its latest point, check the mark
//   npm run c1:rehearse -- --cleanup <cluster>    delete the restored copy
//   add --dry-run to print the AWS commands without running them
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const dry = args.includes('--dry-run');
const env = args.find((a) => a.startsWith('--env='))?.slice(6) ?? 'staging';
const label = { dev: 'Dev', staging: 'Staging' }[env];
if (!label) { console.error('The rehearsal runs on dev or staging only.'); process.exit(1); }
const stack = (part) => `Senoryx-${label}-${part}`;

let fake = 0;
function aws(...a) {
  if (dry) { console.log(`  aws ${a.join(' ')}`); fake++; return a.includes('--query') ? `dry-run-value-${fake}` : '{}'; }
  return execFileSync('aws', [...a, '--region', 'ap-south-1'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], shell: process.platform === 'win32' }).trim();
}
const json = (s) => (dry ? {} : JSON.parse(s));
const resource = (type) => aws('cloudformation', 'describe-stack-resources', '--stack-name', stack('NetworkDb'), '--query', `StackResources[?ResourceType=='${type}'].PhysicalResourceId | [0]`, '--output', 'text');
let migratorName;
const migrator = () => migratorName ??= aws('cloudformation', 'describe-stacks', '--stack-name', stack('Migrations'), '--query', "Stacks[0].Outputs[?OutputKey=='MigratorFunctionName'].OutputValue", '--output', 'text');
function invoke(payload) {
  const out = join(tmpdir(), `senoryx-rehearsal-${process.pid}.json`);
  const meta = json(aws('lambda', 'invoke', '--function-name', migrator(), '--cli-binary-format', 'raw-in-base64-out', '--payload', JSON.stringify(payload), out));
  if (dry) return { mark: payload.readMarkFrom ? 'recovery mark (dry run)' : undefined };
  const body = readFileSync(out, 'utf8'); rmSync(out, { force: true });
  if (meta.FunctionError) throw new Error(body);
  return JSON.parse(body);
}
const wait = (ms) => (dry ? Promise.resolve() : new Promise((r) => setTimeout(r, ms)));
const minutes = (ms) => `${(ms / 60000).toFixed(1)} min`;

if (args.includes('--mark')) {
  const at = new Date().toISOString();
  invoke({ mark: at });
  console.log(`Marked ${env} at ${at}. Wait at least 5 minutes, then run --restore.`);
} else if (args.includes('--restore')) {
  const started = Date.now();
  const source = resource('AWS::RDS::DBCluster');
  const target = `${source}-rehearsal-${new Date(started).toISOString().slice(0, 16).replace(/[-:T]/g, '')}`.toLowerCase();
  const c = json(aws('rds', 'describe-db-clusters', '--db-cluster-identifier', source)).DBClusters?.[0] ?? {};
  console.log(`Restoring ${source} to its latest restorable time as ${target}…`);
  aws('rds', 'restore-db-cluster-to-point-in-time', '--source-db-cluster-identifier', source, '--db-cluster-identifier', target,
    '--use-latest-restorable-time', '--db-subnet-group-name', c.DBSubnetGroup ?? 'SUBNET_GROUP',
    '--vpc-security-group-ids', ...(c.VpcSecurityGroups ?? [{ VpcSecurityGroupId: 'SECURITY_GROUP' }]).map((g) => g.VpcSecurityGroupId),
    '--kms-key-id', c.KmsKeyId ?? 'KMS_KEY', '--serverless-v2-scaling-configuration', 'MinCapacity=0.5,MaxCapacity=4', '--no-deletion-protection');
  aws('rds', 'create-db-instance', '--db-instance-identifier', `${target}-writer`, '--db-cluster-identifier', target, '--engine', 'aurora-postgresql', '--db-instance-class', 'db.serverless');
  aws('rds', 'wait', 'db-instance-available', '--db-instance-identifier', `${target}-writer`);
  const restored = json(aws('rds', 'describe-db-clusters', '--db-cluster-identifier', target)).DBClusters?.[0] ?? {};
  // The marked row must be in the copy, and the copy is usable as soon as the mark can be read from it.
  let mark = null;
  for (let i = 0; i < 20 && !mark; i++) { try { mark = invoke({ readMarkFrom: restored.Endpoint ?? 'ENDPOINT' }).mark; } catch (e) { console.log(`  not ready yet: ${String(e.message).slice(0, 120)}`); await wait(30000); } }
  const ready = Date.now();
  const markedAt = mark ? Date.parse(mark.replace('recovery mark ', '')) : NaN;
  const lost = c.LatestRestorableTime ? started - Date.parse(c.LatestRestorableTime) : NaN;
  console.log(`\nRestored copy: ${target} (${restored.Endpoint ?? 'dry run'})`);
  console.log(`Mark found: ${mark ?? 'no'}${Number.isFinite(markedAt) ? ` (written ${minutes(started - markedAt)} before the restore)` : ''}`);
  console.log(`Data that could be lost (restore start minus latest restorable time): ${Number.isFinite(lost) ? minutes(lost) : 'unknown'}   target ≤ 5 min`);
  console.log(`Time to a working copy: ${minutes(ready - started)}   target ≤ 240 min`);
  console.log(`\nAdd these to the log in infra/cdk/RECOVERY.md, then run: npm run c1:rehearse -- --cleanup ${target}`);
  if (!dry && (!mark || !(lost <= 5 * 60000) || ready - started > 4 * 3600000)) process.exitCode = 1;
} else if (args.includes('--cleanup')) {
  const target = args[args.indexOf('--cleanup') + 1];
  if (!target || !/-rehearsal-\d{12}$/.test(target)) { console.error('Give the rehearsal copy name printed by --restore. Only *-rehearsal-* copies can be deleted here.'); process.exit(1); }
  aws('rds', 'delete-db-instance', '--db-instance-identifier', `${target}-writer`, '--skip-final-snapshot');
  aws('rds', 'wait', 'db-instance-deleted', '--db-instance-identifier', `${target}-writer`);
  aws('rds', 'delete-db-cluster', '--db-cluster-identifier', target, '--skip-final-snapshot');
  console.log(`Deleting ${target}.`);
} else {
  console.log('Use --mark, --restore or --cleanup <copy>. See infra/cdk/RECOVERY.md.');
}
