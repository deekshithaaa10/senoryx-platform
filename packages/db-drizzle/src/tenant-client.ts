// Placeholder: wrap every DB transaction with SET LOCAL app.tenant_id so PostgreSQL RLS is enforced.
export async function withTenant<T>(_tenantId: string, _fn: () => Promise<T>): Promise<T> {
  throw new Error('Not implemented: wire Drizzle pg Pool + SET LOCAL app.tenant_id');
}
