import { readdirSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { config, dataDir } from './config.ts';

export type Row = Record<string, any>;
export interface Tx {
  q<T = Row>(sql: string, params?: unknown[]): Promise<T[]>;
  one<T = Row>(sql: string, params?: unknown[]): Promise<T | undefined>;
}
interface Driver {
  transaction<T>(fn: (run: (sql: string, params?: unknown[]) => Promise<Row[]>) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

// Numbers come back as numbers and calendar dates as plain text, on both drivers.
const parsers = { 20: Number, 1700: Number, 1082: (v: string) => v };

/** Postgres inside the Node process. No install needed; used when DATABASE_URL is not set. */
async function embedded(): Promise<Driver> {
  const [{ PGlite }, { citext }, { btree_gist }, { pgcrypto }, { vector }] = await Promise.all([
    import('@electric-sql/pglite'),
    import('@electric-sql/pglite/contrib/citext'),
    import('@electric-sql/pglite/contrib/btree_gist'),
    import('@electric-sql/pglite/contrib/pgcrypto'),
    import('@electric-sql/pglite-pgvector'),
  ]);
  const dir = process.env.DB_IN_MEMORY ? undefined : join(dataDir, 'pg');
  if (dir) mkdirSync(dataDir, { recursive: true });
  const pg = await PGlite.create({ dataDir: dir, parsers, extensions: { citext, btree_gist, pgcrypto, vector } });
  return {
    transaction: (fn) => pg.transaction((tx) => fn(async (sql, params) => (await tx.query<Row>(sql, params as any[])).rows)) as any,
    exec: async (sql) => { await pg.exec(sql); },
    close: () => pg.close(),
  };
}

async function server(url: string): Promise<Driver> {
  const pg = (await import('pg')).default;
  for (const [oid, fn] of Object.entries(parsers)) pg.types.setTypeParser(Number(oid), fn as any);
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  return {
    async transaction(fn) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const out = await fn(async (sql, params) => (await c.query(sql, params as any[])).rows);
        await c.query('COMMIT');
        return out;
      } catch (e) {
        await c.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        c.release();
      }
    },
    exec: async (sql) => { await pool.query(sql); },
    close: () => pool.end(),
  };
}

let driver: Promise<Driver> | undefined;
const getDriver = () => (driver ??= config.databaseUrl ? server(config.databaseUrl) : embedded());

async function scoped<T>(tenantId: string | null, system: boolean, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const d = await getDriver();
  return d.transaction(async (run) => {
    // Drop to a role that row security applies to, for this transaction only.
    await run('SET LOCAL ROLE senoryx_app');
    await run(`SELECT set_config('app.tenant_id', $1, true), set_config('app.is_superadmin', $2, true)`, [tenantId ?? '', String(system)]);
    const q = (sql: string, params: unknown[] = []) => run(sql, params) as Promise<any[]>;
    return fn({ q, one: async (sql, params) => (await q(sql, params))[0] });
  });
}

/** All tenant data goes through here: Postgres itself hides every other tenant's rows. */
export const withTenant = <T>(tenantId: string, fn: (tx: Tx) => Promise<T>) => scoped(tenantId, false, fn);

/** Crosses tenants. Only for sign-in, background workers and platform admin routes. */
export const withSystem = <T>(fn: (tx: Tx) => Promise<T>) => scoped(null, true, fn);

export async function migrate() {
  const d = await getDriver();
  await d.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())');
  const done = new Set((await d.transaction((run) => run('SELECT name FROM schema_migrations'))).map((r) => r.name));
  for (const name of readdirSync('db/migrations').filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(name)) continue;
    await d.exec(readFileSync(join('db/migrations', name), 'utf8'));
    await d.transaction((run) => run('INSERT INTO schema_migrations (name) VALUES ($1)', [name]));
  }
}

export const closeDb = async () => { if (driver) await (await driver).close(); driver = undefined; };
