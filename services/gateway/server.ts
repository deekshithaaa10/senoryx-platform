import { serve } from '@hono/node-server';
import { config, isLocal } from '../../packages/server-kit/config.ts';
import { closeDb, migrate } from '../../packages/server-kit/db.ts';
import { startWorkers } from '../workers/index.ts';
import { app } from './app.ts';
import { seed } from './seed.ts';

await migrate();
await seed({ demo: isLocal });
startWorkers();
const server = serve({ fetch: app.fetch, port: config.port, hostname: process.env.API_HOST ?? '127.0.0.1' }, () => console.log(`API ready on http://localhost:${config.port}`));

for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => { server.close(); closeDb().finally(() => process.exit(0)); });
