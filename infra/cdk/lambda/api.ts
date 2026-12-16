// The API function: the same Hono app as `npm run dev`, behind API Gateway.
import type { APIGatewayProxyEventV2, Context } from 'aws-lambda';
import { loadSecrets } from './secrets.ts';

type Handler = (event: APIGatewayProxyEventV2, context: Context) => Promise<unknown>;
let ready: Promise<Handler> | undefined;

// Secrets must be in place before the app's config is read, so the app is imported only after loadSecrets().
const start = async (): Promise<Handler> => {
  await loadSecrets();
  const [{ handle }, { app }] = await Promise.all([import('hono/aws-lambda'), import('../../../services/gateway/app.ts')]);
  return handle(app) as unknown as Handler;
};

export const handler = async (event: APIGatewayProxyEventV2, context: Context) => {
  ready ??= start().catch((e) => { ready = undefined; throw e; });
  return (await ready)(event, context);
};
