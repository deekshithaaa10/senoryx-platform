import { randomUUID } from 'node:crypto';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { SignJWT, jwtVerify } from 'jose';
import { z } from 'zod';
import { config, isLocal } from './config.ts';
import { safeEqual } from './crypto.ts';
import { withSystem, withTenant, type Tx } from './db.ts';
import { AppError, fromDatabaseError } from './errors.ts';
import { log } from './log.ts';
import { currentTrace, traceId, type Source } from './trace.ts';

export type Role = 'org_admin' | 'recruiter' | 'internal_interviewer' | 'external_expert' | 'ai_operator';
export interface Actor {
  kind: 'staff' | 'candidate' | 'api' | 'system';
  id: string | null;
  name: string;
  email: string;
  role: string;
  tenantId: string;
  isPlatformAdmin: boolean;
  source: Source;
  requestId?: string;
  ip?: string;
}
export type Env = { Variables: { requestId: string; actor: Actor } };
export type Ctx = Context<Env>;

export const ROLE_LABEL: Record<string, string> = {
  platform_admin: 'Platform admin', org_admin: 'Organization admin', recruiter: 'Recruiter',
  internal_interviewer: 'Interviewer', external_expert: 'External expert', ai_operator: 'AI operator',
  candidate: 'Candidate', ats_api: 'ATS integration', system: 'Automation',
};
export const HIRING: Role[] = ['org_admin', 'recruiter'];
export const INTERVIEWERS: Role[] = ['org_admin', 'recruiter', 'internal_interviewer', 'external_expert'];
export const system = (tenantId: string): Actor =>
  ({ kind: 'system', id: null, name: 'Senoryx', email: '', role: 'system', tenantId, isPlatformAdmin: false, source: 'system' });

export function service() {
  const app = new Hono<Env>();
  app.onError(onError);
  return app;
}

export function onError(err: Error, c: Context) {
  let e = err instanceof AppError ? err : fromDatabaseError(err);
  if (!e && err instanceof z.ZodError) {
    const first = err.issues[0];
    const field = first?.path.join('.').replaceAll('_', ' ');
    e = new AppError('INC_SYS_001', first ? `${field ? field[0].toUpperCase() + field.slice(1) + ': ' : ''}${first.message}` : undefined,
      err.issues.map((i) => ({ field: i.path.join('.'), message: i.message })));
  }
  if (!e) {
    log('error', 'unhandled', { path: c.req.path, message: err.message, stack: err.stack });
    e = new AppError('INC_SYS_003');
  }
  const requestId = c.get('requestId') ?? randomUUID();
  return c.json({
    error: { code: e.code, message: e.message, httpStatus: e.http, retryable: e.retryable, details: e.details, traceId: traceId() ?? requestId, requestId },
  }, e.http as any);
}

export async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  // JSON only, so another site cannot post a plain form using your cookie.
  if (!c.req.header('content-type')?.includes('application/json')) throw new AppError('INC_SYS_001', 'Send the request as JSON.');
  return schema.parse(await c.req.json().catch(() => { throw new AppError('INC_SYS_001', 'The request body is not valid JSON.'); }));
}

export const id = (c: Context, name = 'id') => z.uuid().parse(c.req.param(name));
export const actor = (c: Ctx) => c.get('actor');
export const db = <T>(c: Ctx, fn: (tx: Tx) => Promise<T>) => withTenant(actor(c).tenantId, fn);

// ---- Sessions -------------------------------------------------------------
const key = new TextEncoder().encode(config.secret);
export const STAFF_COOKIE = 'snx_session';
export const CANDIDATE_COOKIE = 'snx_candidate';

export async function startSession(c: Context, cookie: string, claims: Record<string, unknown>, hours = 12) {
  const token = await new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setAudience(cookie)
    .setExpirationTime(`${hours}h`).sign(key);
  setCookie(c, cookie, token, { httpOnly: true, sameSite: 'Lax', secure: !isLocal, path: '/', maxAge: hours * 3600 });
}
export const endSession = (c: Context, cookie: string) => deleteCookie(c, cookie, { path: '/' });

async function readSession(c: Context, cookie: string) {
  const token = getCookie(c, cookie) ?? c.req.header('authorization')?.replace(/^Bearer /i, '');
  if (!token) throw new AppError('INC_AUTH_001');
  try {
    return (await jwtVerify(token, key, { audience: cookie })).payload as any;
  } catch {
    throw new AppError('INC_AUTH_001');
  }
}

/** Signed-in staff. The membership is re-read every time, so removing someone takes effect at once. */
export const staff = (...roles: Role[]): MiddlewareHandler<Env> => async (c, next) => {
  const s = await readSession(c, STAFF_COOKIE);
  const u = await withSystem((tx) => tx.one(
    `SELECT u.id, u.full_name, u.email, u.is_platform_admin, m.role, o.status AS org_status
       FROM users u
       LEFT JOIN organization_memberships m ON m.user_id = u.id AND m.tenant_id = $2 AND m.role = $3 AND m.status = 'active'
       LEFT JOIN organizations o ON o.id = m.tenant_id AND o.deleted_at IS NULL
      WHERE u.id = $1 AND u.status = 'active'`, [s.sub, s.tid ?? null, s.role ?? null]));
  if (!u || (s.tid && !u.role) || (!s.tid && !u.is_platform_admin)) throw new AppError('INC_AUTH_001');
  if (s.tid && !['active', 'provisioning'].includes(u.org_status)) throw new AppError('INC_TENANT_002');
  if (!s.tid && roles.length) throw new AppError('INC_TENANT_001', 'Open an organization first.');
  if (roles.length && !roles.includes(u.role)) throw new AppError('INC_AUTH_002');
  c.set('actor', {
    kind: 'staff', id: u.id, name: u.full_name, email: u.email, role: s.tid ? u.role : 'platform_admin', tenantId: s.tid ?? '',
    isPlatformAdmin: u.is_platform_admin, source: currentTrace()?.source ?? 'ui', requestId: c.get('requestId'), ip: clientIp(c),
  });
  await next();
};

export const platformAdmin: MiddlewareHandler<Env> = async (c, next) => {
  await staff()(c, async () => {
    if (!c.get('actor').isPlatformAdmin) throw new AppError('INC_AUTH_002');
    await next();
  });
};

/** Other services send the shared internal token. Without one set, only a signed-in platform admin gets in. */
export const internal: MiddlewareHandler<Env> = async (c, next) => {
  const sent = c.req.header('x-internal-token');
  if (sent && config.internalToken && safeEqual(sent, config.internalToken)) return next();
  return platformAdmin(c, next);
};

export const candidate: MiddlewareHandler<Env> = async (c, next) => {
  const s = await readSession(c, CANDIDATE_COOKIE);
  const p = await withTenant(s.tid, (tx) => tx.one('SELECT id, full_name, email, erased_at FROM candidates WHERE id = $1 AND deleted_at IS NULL', [s.sub]));
  if (!p) throw new AppError('INC_AUTH_001');
  if (p.erased_at) throw new AppError('INC_CAND_004');
  c.set('actor', {
    kind: 'candidate', id: p.id, name: p.full_name, email: p.email, role: 'candidate', tenantId: s.tid,
    isPlatformAdmin: false, source: 'ui', requestId: c.get('requestId'), ip: clientIp(c),
  });
  await next();
};

export function clientIp(c: Context): string | undefined {
  const ip = (c.req.header('x-forwarded-for') ?? '').split(',')[0].trim().replace(/^::ffff:/, '');
  return /^[\da-f.:]+$/i.test(ip) ? ip : undefined;
}
