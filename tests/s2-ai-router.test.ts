// The other AI tests use a pretend router. This one goes through Akhil's real router and prompt registry over HTTP, so a
// change on either side that breaks the other shows up here. Only the AI company's answer is made up.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { serve } from '@hono/node-server';
import { config } from '../packages/server-kit/config.ts';
import { publishPrompts } from '../services/core-node/publish-prompts.ts';
import { providers } from '../services/intelligent/providers.ts';
import { suggestion } from './support-ai.ts';
import { app, closeDb, is, JD, newJob, round, start, withTenant, type World } from './support.ts';

let w: World, server: any;
const standIn = providers.gemini.complete, asked: { taskType: string; system: string; user: string }[] = [];
before(async () => {
  w = await start();
  const port = await new Promise((r) => { server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, (i) => r(i.port)); });
  config.aiRouterUrl = `http://127.0.0.1:${port}/v1`;
});
after(async () => { providers.gemini.complete = standIn; server.close(); await closeDb(); });

/** What the AI company answers from now on. */
const answer = (out: object) => {
  asked.length = 0;
  providers.gemini.complete = async (call) => { asked.push(call); return { text: JSON.stringify(out), inputTokens: 900, outputTokens: 400 }; };
};

test('S2 contracts: our prompts and calls work with the real AI router', async () => {
  assert.deepEqual(await publishPrompts(config.aiRouterUrl!, config.internalToken!), ['question_gen', 'jd_enhance', 'jd_parse']);
  assert.deepEqual(await publishPrompts(config.aiRouterUrl!, config.internalToken!), [], 'publishing again changes nothing');
  await assert.rejects(publishPrompts(config.aiRouterUrl!, 'wrong token'));

  const j = await newJob(w.jordan), r = await round(w.jordan, j.id);
  answer(suggestion(2));
  assert.equal(is(await w.jordan.post(`/rounds/${r.id}/generate-questions`), 201).questions.length, 2);
  answer({ description: 'You will build services with Node.js and PostgreSQL that hiring teams use every day.' });
  is(await w.jordan.post(`/jobs/${j.id}/enhance-description`), 200);
  const [call] = asked;
  assert.equal(call.taskType, 'jd_enhance');
  assert.ok(call.user.includes(j.title) && call.user.includes(JD), call.user);
  assert.ok(!/\{\{/.test(call.system + call.user), 'every blank in the prompt is filled');
  answer({ title: 'Data Engineer', must_have_skills: ['Python'], nice_to_have_skills: [], experience_min_yrs: 5, experience_max_yrs: null, location: null, work_mode: 'remote', ctc_min_inr: null, ctc_max_inr: null });
  assert.equal(is(await w.jordan.post('/jobs/parse-jd', { text: 'Data Engineer, remote. 5+ years of Python.' }), 200).read_by, 'ai');

  const used = await withTenant(w.north, (tx) => tx.q(`SELECT DISTINCT task_type FROM ai_provider_usage_logs ORDER BY 1`));
  assert.deepEqual(used.map((u) => u.task_type), ['jd_enhance', 'jd_parse', 'question_gen'], 'the cost is booked to the company');
});
