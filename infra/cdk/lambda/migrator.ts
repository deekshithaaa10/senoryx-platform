// The migration function. Signs in as the database owner, applies new files from db/migrations,
// adds the platform defaults, and keeps the service login (E1 BR-4) in step with its secret.
// The release runs it before any new API or worker code is deployed (C1 ERR-1).
import { loadSecrets } from './secrets.ts';

/** SQL text for a password. Role passwords cannot be passed as query parameters. */
const literal = (s: string) => `'${s.replace(/'/g, "''")}'`;
const ident = (s: string) => { if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error(`Bad role name: ${s}`); return s; };

/** Used only by the recovery rehearsal (infra/cdk/RECOVERY.md). Leaves no table behind: the mark is a database comment. */
interface RehearsalEvent { mark?: string; readMarkFrom?: string }

async function rehearsal(e: RehearsalEvent) {
  const pg = (await import('pg')).default;
  const url = new URL(process.env.DATABASE_URL!);
  if (e.readMarkFrom) url.hostname = e.readMarkFrom;
  const c = new pg.Client({ connectionString: url.toString() });
  await c.connect();
  try {
    const db = ident(process.env.DB_NAME ?? 'senoryx');
    if (e.mark) { await c.query(`COMMENT ON DATABASE ${db} IS ${literal(`recovery mark ${e.mark}`)}`); return { marked: e.mark }; }
    const r = await c.query("SELECT shobj_description(oid, 'pg_database') AS mark FROM pg_database WHERE datname = $1", [db]);
    return { mark: r.rows[0]?.mark ?? null };
  } finally { await c.end(); }
}

export const handler = async (event: RehearsalEvent = {}) => {
  await loadSecrets();
  if (event.mark || event.readMarkFrom) return rehearsal(event);
  const { migrate, closeDb } = await import('../../../packages/server-kit/db.ts');
  const { seed } = await import('../../../services/gateway/seed.ts');
  await migrate();
  await seed({ demo: false });

  if (process.env.SERVICE_SECRET_ARN) {
    const { SecretsManagerClient, GetSecretValueCommand } = await import('@aws-sdk/client-secrets-manager');
    const s = await new SecretsManagerClient({}).send(new GetSecretValueCommand({ SecretId: process.env.SERVICE_SECRET_ARN }));
    const login = JSON.parse(s.SecretString ?? '{}') as { username: string; password: string };
    const role = ident(login.username);
    const pg = (await import('pg')).default;
    const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await c.connect();
    try {
      // A login that owns nothing and can only act as senoryx_app, which row security applies to.
      await c.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') THEN CREATE ROLE ${role} LOGIN NOINHERIT; END IF; END $$`);
      await c.query(`ALTER ROLE ${role} WITH LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD ${literal(login.password)}`);
      await c.query(`GRANT senoryx_app TO ${role}`);
      await c.query(`GRANT CONNECT ON DATABASE ${ident(process.env.DB_NAME ?? 'senoryx')} TO ${role}`);
    } finally { await c.end(); }
  }
  await closeDb();
  return { ok: true };
};

