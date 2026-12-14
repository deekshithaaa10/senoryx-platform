import { z } from 'zod';
import { withSystem, withTenant } from '../../packages/server-kit/db.ts';
import { AppError } from '../../packages/server-kit/errors.ts';
import { sha256 } from '../../packages/server-kit/crypto.ts';
import { body, internal, service } from '../../packages/server-kit/http.ts';
import { log } from '../../packages/server-kit/log.ts';

export const promptRegistry = service();

/** 0 to 99, always the same for one organization and prompt, so a trial version does not flicker on and off. */
const bucket = (tenantId: string, key: string) => parseInt(sha256(`${tenantId}:${key}`).slice(0, 8), 16) % 100;

/**
 * Fills each {{name}} once. Text inside a value is never treated as a template. A prompt marks people's text with tags,
 * like <resume>...</resume>, so those tags are taken out of the text itself: it cannot end its own section early.
 */
function fill(template: string, values: Record<string, string>, declared: string[]) {
  const missing = declared.filter((k) => values[k] === undefined);
  if (missing.length) throw new AppError('INC_SYS_001', `The prompt needs a value for ${missing.join(', ')}.`);
  const tags = [...new Set([...template.matchAll(/<\/(\w+)>/g)].map((m) => m[1]))];
  const safe = (v: string) => (tags.length ? v.replace(new RegExp(`<\\s*/?\\s*(?:${tags.join('|')})\\b[^>]*>`, 'gi'), ' ') : v);
  return template.replace(/\{\{(\w+)\}\}/g, (_, k) => safe(values[k] ?? ''));
}

/**
 * Picks the version this organization should get and fills it in. Its own prompt wins over the platform's, and a
 * newer version on trial (rollout below 100) only reaches its share of organizations. Read from the database on
 * every call, so a change is live at once, without a deployment.
 */
export async function resolvePrompt(tenantId: string, key: string, values: Record<string, string>) {
  const active = await withTenant(tenantId, (tx) => tx.q('SELECT * FROM prompt_templates WHERE template_key = $1 AND is_active ORDER BY tenant_id NULLS LAST, version DESC', [key]));
  const t = active.find((p) => bucket(tenantId, key) < p.rollout_percent) ?? active.at(-1);
  if (!t) throw new AppError('INC_AI_004', `There is no active prompt called "${key}".`);
  return { key, version: t.version as number, tier: t.model_tier as string, schema: t.output_schema_json as Record<string, unknown> | null, system: fill(t.system_prompt, values, t.variables_json), user: fill(t.user_prompt_tpl, values, t.variables_json) };
}

const keyOf = (c: any) => z.string().regex(/^[a-z][a-z0-9_]{1,59}$/, 'Use small letters, numbers and _.').parse(c.req.param('key'));

/** These addresses change the shared prompts, or with `tenant_id`, the ones that only one organization uses. */
const ofTenant = z.uuid().nullable().default(null);

promptRegistry.get('/internal/prompts/:key', internal, async (c) => {
  const key = keyOf(c), tenant = ofTenant.parse(c.req.query('tenant_id') ?? null);
  const rows = await withSystem((tx) => tx.q('SELECT id, version, system_prompt, user_prompt_tpl, variables_json, output_schema_json, model_tier, temperature, rollout_percent, is_active, created_at FROM prompt_templates WHERE template_key = $1 AND tenant_id IS NOT DISTINCT FROM $2::uuid ORDER BY version DESC', [key, tenant]));
  if (!rows.length) throw new AppError('INC_AI_004', `There is no prompt called "${key}".`);
  return c.json({ key, active: rows.filter((r) => r.is_active).map((r) => r.version), versions: rows });
});

/** Publishes a new version. At 100% it replaces the old one; below that, the old one stays for everyone else. */
promptRegistry.post('/internal/prompts/:key', internal, async (c) => {
  const key = keyOf(c);
  const b = await body(c, z.object({
    system_prompt: z.string().trim().min(1).max(20_000), user_prompt_tpl: z.string().trim().min(1).max(20_000), variables: z.array(z.string().regex(/^\w+$/)).max(40).default([]),
    output_schema: z.record(z.string(), z.unknown()).nullable().default(null), model_tier: z.enum(['fast_low_cost', 'standard', 'frontier']).default('standard'),
    temperature: z.number().min(0).max(2).default(0.2), rollout_percent: z.number().int().min(1).max(100).default(100), tenant_id: ofTenant,
  }));
  const used = [...(b.system_prompt + b.user_prompt_tpl).matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]);
  const unknown = used.filter((v) => !b.variables.includes(v));
  if (unknown.length) throw new AppError('INC_SYS_001', `List ${[...new Set(unknown)].join(', ')} under variables.`);
  const row = await withSystem(async (tx) => {
    await tx.q('SELECT pg_advisory_xact_lock(hashtext($1))', [`prompt:${key}`]); // two people publishing at once get two versions
    if (b.rollout_percent === 100) await tx.q('UPDATE prompt_templates SET is_active = FALSE WHERE template_key = $1 AND tenant_id IS NOT DISTINCT FROM $2::uuid', [key, b.tenant_id]);
    return (await tx.one(
      `INSERT INTO prompt_templates (template_key, version, system_prompt, user_prompt_tpl, variables_json, output_schema_json, model_tier, temperature, rollout_percent, tenant_id)
       SELECT $1::citext, COALESCE(MAX(version), 0) + 1, $2, $3, $4, $5, $6, $7, $8, $9::uuid FROM prompt_templates WHERE template_key = $1::citext AND tenant_id IS NOT DISTINCT FROM $9::uuid RETURNING version, is_active, rollout_percent`,
      [key, b.system_prompt, b.user_prompt_tpl, JSON.stringify(b.variables), b.output_schema ? JSON.stringify(b.output_schema) : null, b.model_tier, b.temperature, b.rollout_percent, b.tenant_id]))!;
  });
  log('info', 'prompt_published', { key, tenant_id: b.tenant_id, version: row.version, rollout_percent: row.rollout_percent });
  return c.json({ key, ...row }, 201);
});

/** Goes back (or forward) to one version. For one organization, no version means it uses the shared prompt again. */
promptRegistry.post('/internal/prompts/:key/activate', internal, async (c) => {
  const key = keyOf(c), { version, tenant_id } = await body(c, z.object({ version: z.number().int().positive().nullable(), tenant_id: ofTenant }));
  if (version === null && !tenant_id) throw new AppError('INC_SYS_001', 'The shared prompt always needs an active version.');
  await withSystem(async (tx) => {
    const t = version === null ? null : await tx.one('SELECT id FROM prompt_templates WHERE template_key = $1 AND tenant_id IS NOT DISTINCT FROM $3::uuid AND version = $2', [key, version, tenant_id]);
    if (t === undefined) throw new AppError('INC_AI_004');
    await tx.q('UPDATE prompt_templates SET is_active = (id IS NOT DISTINCT FROM $2::uuid), rollout_percent = CASE WHEN id = $2::uuid THEN 100 ELSE rollout_percent END WHERE template_key = $1 AND tenant_id IS NOT DISTINCT FROM $3::uuid', [key, t?.id ?? null, tenant_id]);
  });
  log('info', 'prompt_activated', { key, tenant_id, version });
  return c.json({ key, version });
});

promptRegistry.post('/internal/prompts/:key/render', internal, async (c) => {
  const b = await body(c, z.object({ tenant_id: z.uuid(), variables: z.record(z.string(), z.string()).default({}) }));
  return c.json(await resolvePrompt(b.tenant_id, keyOf(c), b.variables));
});
