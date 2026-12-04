import { randomUUID } from 'node:crypto';
import { secureHeaders } from 'hono/secure-headers';
import { config } from '../../packages/server-kit/config.ts';
import { withSystem } from '../../packages/server-kit/db.ts';
import { AppError } from '../../packages/server-kit/errors.ts';
import { service } from '../../packages/server-kit/http.ts';
import { log } from '../../packages/server-kit/log.ts';
import { ats } from '../core-node/ats-billing-service.ts';
import { candidates } from '../core-node/candidates-pipeline-service.ts';
import { identity } from '../core-node/identity-tenant-service.ts';
import { interviews } from '../core-node/interviews-room-service.ts';
import { jobs } from '../core-node/jobs-questions-service.ts';
import { notifications } from '../core-node/notification-service.ts';
import { reporting } from '../core-node/reporting-analytics-service.ts';
import { queue } from '../core-node/work-queue-ops-service.ts';

// One process runs all eight services. Each is its own app, so each can also be deployed alone.
export const app = service();

app.use(secureHeaders());
app.use(async (c, next) => {
  const requestId = randomUUID();
  c.set('requestId', requestId);
  c.header('x-request-id', requestId);
  // A browser page on another site may not change anything here.
  const origin = c.req.header('origin');
  if (origin && !['GET', 'HEAD'].includes(c.req.method) && origin !== config.webOrigin) throw new AppError('INC_AUTH_002', 'Requests from that site are not allowed.');
  const t = performance.now();
  await next();
  if (c.req.method !== 'GET' || c.res.status >= 500) log(c.res.status >= 500 ? 'error' : 'info', 'request', { method: c.req.method, path: c.req.path.replace(/(candidate-auth\/)[^/]+/, '$1…'), status: c.res.status, ms: Math.round(performance.now() - t), requestId });
});

app.get('/health', async (c) => { await withSystem((tx) => tx.q('SELECT 1')); return c.json({ ok: true }); });
for (const s of [identity, jobs, candidates, interviews, queue, notifications, reporting, ats]) app.route('/v1', s);
app.notFound(() => { throw new AppError('INC_SYS_001', 'Not found.', undefined, 404); });
