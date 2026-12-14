// Puts the Jobs module's prompts in the AI router's prompt registry. Run it once for each release that changes them:
//   AI_ROUTER_URL=https://… INTERNAL_API_TOKEN=… npx tsx services/core-node/publish-prompts.ts
import { pathToFileURL } from 'node:url';
import { config } from '../../packages/server-kit/config.ts';
import { PROMPTS } from './jobs-ai.ts';

/** Publishes each prompt that isn't already live as written in jobs-ai.ts, and returns the names of those it published. */
export async function publishPrompts(url: string, token: string): Promise<string[]> {
  const headers = { 'content-type': 'application/json', 'x-internal-token': token }, published: string[] = [];
  for (const p of PROMPTS) {
    const at = `${url}/internal/prompts/${p.key}`, now = await fetch(at, { headers });
    if (!now.ok && now.status !== 404) throw new Error(`Could not read ${p.key}: ${now.status} ${await now.text()}`);
    const live = now.ok && (await now.json()).versions.find((v: any) => v.is_active && v.rollout_percent === 100);
    if (live && live.system_prompt === p.system && live.user_prompt_tpl === p.user) continue;
    const sent = await fetch(at, {
      method: 'POST', headers, body: JSON.stringify({ system_prompt: p.system, user_prompt_tpl: p.user, variables: p.variables, model_tier: p.tier, temperature: p.temperature }),
    });
    if (!sent.ok) throw new Error(`Could not publish ${p.key}: ${sent.status} ${await sent.text()}`);
    published.push(p.key);
  }
  return published;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!config.aiRouterUrl?.startsWith('http') || !config.internalToken) throw new Error('Set AI_ROUTER_URL and INTERNAL_API_TOKEN first.');
  const done = await publishPrompts(config.aiRouterUrl, config.internalToken);
  console.log(done.length ? `Published ${done.join(', ')}.` : 'Every prompt is already up to date.');
}
