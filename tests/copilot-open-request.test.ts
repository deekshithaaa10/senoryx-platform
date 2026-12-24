// Spec S6: rules of a conversation that a second reading of the code found: what stays open, what is asked of which model, and
// what the writing model gets (AC-39, AC-44 to AC-46, AC-51 to AC-53). The test plays the AI companies.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { type Client, closeDb, is, signIn, start, withSystem, withTenant } from './support.ts';
import { addJob, addPerson, addTask, ask, at, chat, company, names, people, sent, writes } from './support-copilot.ts';

const { ProviderError, providers } = await import('../services/intelligent/providers.ts');
const MARK = 'Written by AI. Please check it before you use it.', NOT_BY_THAT = /^I do not choose people by gender/, WAITS = 'Your earlier request still waits for your yes.';
let c: Awaited<ReturnType<typeof company>>, job: any, tariq: any;
const played = { ...providers };
const plain = () => withSystem((tx) => tx.q('DELETE FROM ai_circuits')).then(() => { Object.assign(providers, played); });
/** Lets a company answer after so many ms, never, or with this status at once. */
const plays = (who: 'gemini' | 'openai' | 'bedrock', ms: number | 'never', status?: number) => {
  providers[who] = { ...played[who], complete: async (x: any) => { if (status) throw new ProviderError(`HTTP ${status}`, status); await new Promise<void>((yes) => { if (ms !== 'never') setTimeout(yes, ms); }); return played[who].complete(x); } };
};
const down = () => { for (const k of ['gemini', 'openai', 'bedrock'] as const) plays(k, 0, 503); };
const stage = async (name: string) => (is(await c.recruiter.get(`/candidates?search=${encodeURIComponent(name)}`), 200)[0].applications[0].stage as string);

before(async () => {
  c = await company((await start()).platform, signIn, ['Ira Panel']);
  process.env.AI_COPILOT_TEXT = 'on';
  is(await c.admin.put('/ai-settings', { allow_outside_india: true }), 200);
  job = await addJob(c.tenant, { title: 'Ledger Analyst', location: 'Pune', must_have_skills: ['SQL'] });
  await addJob(c.tenant, { title: 'Child Psychologist', location: 'Pune' });
  tariq = await addPerson(c.tenant, 'Tariq Bold', { city: 'Pune', skills: ['SQL'], years: 9, on: [[job.id, 'interview']] });
  await addPerson(c.tenant, 'Edda Lind', { city: 'Kochi', skills: ['Java'], years: 3, on: [[job.id, 'rejected']] });
  await addTask(c.tenant, 'Order new badges', at(3, '10:00'), c.ids['Rhea Recruiter']);
  await addTask(c.tenant, 'Call the landlord', at(4, '10:00'));
});
after(async () => { writes(); await closeDb(); });

const reject = { tool: 'change_status', args: { candidate: 'Tariq', stage: 'rejected' } };
const NONE = { tool: 'none', args: {} };

test('S6.AC-45 after every aside the request that waits for a yes is named', async () => {
  const say = chat(c.recruiter);
  assert.equal((await say('Reject Tariq', reject)).status, 'needs_confirmation');
  const aside = await say('is he married?', { ...NONE, about: 'hiring' });
  assert.match(aside.text, NOT_BY_THAT);
  assert.ok(aside.text.endsWith(WAITS), aside.text);
  assert.equal(await stage('Tariq'), 'interview');
  await say('no');
});

test('S6.AC-53 without AI a question that is refused leaves the waiting request as it was', async () => {
  const say = chat(c.recruiter);
  await say('Reject Tariq', reject);
  down();
  try {
    for (const [message, status] of [['female candidates in Pune', 200], ['how much did we spend on AI', 403]] as const) {
      const r = await say(message, undefined, status);
      if (status === 200) assert.ok(r.text.includes(WAITS), r.text);
      await withSystem((tx) => tx.q('DELETE FROM ai_circuits'));
    }
    assert.equal((await say('yes')).status, 'succeeded');
    assert.equal(await stage('Tariq'), 'rejected');
  } finally { await plain(); }
  await withTenant(c.tenant, (tx) => tx.q(`UPDATE applications SET stage = 'interview' WHERE candidate_id = $1`, [tariq.id]));
});

test('S6.AC-51 who somebody is never counts, also in the name of a job and in a second look-up', async () => {
  const jd = (title: string) => ask(c.recruiter, `Write a job description for a ${title}`, { tool: 'write_text', args: { kind: 'job_description', job: title } });
  writes(() => 'We are looking for a colleague.');
  assert.match((await jd('young salesman')).text, NOT_BY_THAT);
  // The title of a job that the company has is only its name.
  assert.ok((await jd('Child Psychologist')).text.startsWith(MARK));
  writes(() => 'We are looking for a young colleague for the Ledger Analyst job.');
  assert.doesNotMatch((await jd('Ledger Analyst')).text, /young colleague/);
  writes();
  const both = await ask(c.recruiter, 'Show open jobs and female candidates', { tool: 'list_jobs', args: { status: 'open' }, also: [{ tool: 'find_candidates', args: { query: 'female' } }] });
  assert.match(both.text, NOT_BY_THAT);
  assert.deepEqual(names(both), []);
});

test('S6.AC-46 the writing model gets the whole request', async () => {
  const last = () => sent.filter((s) => s.task === 'copilot_text').at(-1)?.text ?? '';
  writes(() => 'A useful text.');
  const say = chat(c.recruiter);
  assert.equal((await say('Write something for our Kafka engineer in Pune with 6 years', { tool: 'write_text', args: {} })).status, 'needs_details');
  assert.match((await say('hmm', NONE)).text, /What should I write/);
  assert.ok((await say('A job description')).text.startsWith(MARK));
  for (const part of ['Kafka engineer in Pune', '6 years']) assert.ok(last().includes(part), part);
  // A long request is not cut.
  const long = `Write a job description for a payroll lead, pay ₹12 lakh, office in Pune. ${'The team is small and works with care. '.repeat(70)}`.trim();
  assert.ok((await ask(c.recruiter, long, { tool: 'write_text', args: { kind: 'job_description' } })).text.startsWith(MARK));
  for (const part of ['payroll lead', '₹12 lakh', 'office in Pune']) assert.ok(last().includes(part), part);
  writes();
});

test('S6.AC-39 S6.AC-44 not and never in the question count when the model leaves them out', async () => {
  const find = (message: string) => ask(c.recruiter, message, { tool: 'find_candidates', args: { stage: 'rejected' } });
  assert.deepEqual(people(await find('Which candidates were never rejected?')), ['Tariq']);
  assert.deepEqual(people(await find('Which candidates are not rejected?')), ['Tariq']);
  const tasks = await ask(c.recruiter, 'Which tasks are not completed?', { tool: 'list_tasks', args: { view: 'completed' } });
  assert.deepEqual(names(tasks).sort(), ['Call the landlord', 'Order new badges']);
});

test('S6.AC-52 a second model that cannot take the request does not stop the first one', async () => {
  const jobs = (who: Client, status = 200) => ask(who, 'Show my jobs', undefined, status);
  try {
    // Gemini needs 2.5 s. OpenAI is asked after 1.5 s and says at once that the request is wrong.
    plays('gemini', 2500); plays('openai', 0, 400); plays('bedrock', 'never');
    const r = await jobs(c.recruiter);
    assert.deepEqual([r.tool, r.ai.provider], ['list_jobs', 'gemini']);
    // When nobody else is being asked, such an answer ends the call.
    await plain();
    plays('gemini', 0, 400);
    assert.match(JSON.stringify(await ask(c.recruiter, 'Explain in your own words how our hiring feels', undefined, 503)), /could not handle this request/);
    // One model said no and the others were too slow, so it is not only the time.
    await plain();
    plays('gemini', 0, 422); plays('openai', 'never'); plays('bedrock', 'never');
    const slow = JSON.stringify(await ask(c.recruiter, 'Explain in your own words how our hiring feels', undefined, 503));
    assert.doesNotMatch(slow, /took too long/);
  } finally { await plain(); }
});
