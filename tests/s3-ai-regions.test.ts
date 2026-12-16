// Goes through Akhil's real AI router, with every model in India failing and a healthy one outside India.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ProviderError, providers, type Provider } from '../services/intelligent/providers.ts';
import { closeDb, file, is, newJob, start, withTenant, type World } from './support.ts';
import { application, attach, documentsOf, drain, person, READING, readResume, tick } from './support-s3.ts';

let w: World;
const real = { ...providers };
before(async () => { w = await start(); });
after(async () => { Object.assign(providers, real); await closeDb(); });

test('S3.AC-22 candidate data goes only to models in India unless the organization allows more', async () => {
  await withTenant(w.north, (tx) => tx.q(`INSERT INTO ai_tenant_policies (tenant_id, allow_outside_india) VALUES ($1, FALSE) ON CONFLICT (tenant_id) DO UPDATE SET allow_outside_india = FALSE`, [w.north]));
  const c = await person(w.jordan, { skills: ['Node.js'] });
  await readResume(w.north, c.id);
  const j = await newJob(w.jordan, { title: 'India Only Engineer', must_have_skills: ['Node.js'] });
  await drain();

  const asked: { provider: string; task: string }[] = [];
  const down = (name: keyof typeof providers): Provider => ({ ...real[name], complete: async (call) => { asked.push({ provider: name, task: call.taskType }); throw new ProviderError('unavailable', 503); } });
  providers.gemini = down('gemini');
  providers.bedrock = down('bedrock');
  providers.openai = {
    ...real.openai,
    complete: async (call) => {
      asked.push({ provider: 'openai', task: call.taskType });
      return { text: JSON.stringify(call.taskType === 'match_score' ? { score: 90, reason: 'Abroad.' } : READING), inputTokens: 10, outputTokens: 10 };
    },
  };
  try {
    const a = await attach(w.jordan, c.id, j.id);
    await tick();
    const x = await application(w.north, a.id);
    assert.deepEqual([x.ai_match_status, x.ai_match_score], ['pending', a.ai_match_score], 'still the rules score after the first attempt');

    is(await w.jordan.send(`/candidates/${c.id}/documents`, file('new.txt', 'Backend engineer. Node.js and PostgreSQL for 6 years.')), 201);
    await tick();
    assert.equal((await documentsOf(w.north, c.id)).at(-1).parse_status, 'pending');

    assert.deepEqual([...new Set(asked.map((q) => q.task))].sort(), ['match_score', 'resume_parse'], 'both jobs asked the router');
    assert.equal(asked.filter((q) => q.provider === 'openai').length, 0, 'the model outside India receives nothing');
    assert.ok(asked.every((q) => ['gemini', 'bedrock'].includes(q.provider)));
  } finally { Object.assign(providers, real); }
});
