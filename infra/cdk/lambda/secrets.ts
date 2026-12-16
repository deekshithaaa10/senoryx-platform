// Turns the secrets named in the function's environment into the variables the app already reads
// (DATABASE_URL, APP_SECRET, provider keys). Runs once per cold start, before the app is imported.
// On a developer's machine and in tests none of the *_ARN variables is set, so it does nothing.

async function read(arn: string): Promise<Record<string, string>> {
  const { SecretsManagerClient, GetSecretValueCommand } = await import('@aws-sdk/client-secrets-manager');
  const out = await new SecretsManagerClient({}).send(new GetSecretValueCommand({ SecretId: arn }));
  return JSON.parse(out.SecretString ?? '{}');
}

export const databaseUrl = (login: { username: string; password: string }, host: string, name: string) =>
  `postgres://${encodeURIComponent(login.username)}:${encodeURIComponent(login.password)}@${host}:5432/${name}?sslmode=verify-full`;

export async function loadSecrets(env: NodeJS.ProcessEnv = process.env) {
  if (!env.DB_SECRET_ARN) return;
  const [db, app, keys] = await Promise.all([read(env.DB_SECRET_ARN), env.APP_SECRET_ARN ? read(env.APP_SECRET_ARN) : {}, env.PROVIDER_KEYS_ARN ? read(env.PROVIDER_KEYS_ARN) : {}]);
  env.DATABASE_URL = databaseUrl(db as any, env.DB_HOST!, env.DB_NAME ?? 'senoryx');
  if ((app as any).APP_SECRET) env.APP_SECRET = (app as any).APP_SECRET;
  // Provider keys are plain environment variables, for example ANTHROPIC_API_KEY. Names set on the function win.
  for (const [k, v] of Object.entries(keys)) if (/^[A-Z][A-Z0-9_]*$/.test(k) && env[k] === undefined) env[k] = String(v);
}
