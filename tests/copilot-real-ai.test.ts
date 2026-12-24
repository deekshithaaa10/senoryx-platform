// Spec S6: what a real AI model answered on 23 December 2026, word for word, where Copilot then said something wrong
// (AC-49), and look-ups that people asked while no model answered (AC-53).
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { closeDb, signIn, start } from './support.ts';
import { addInterview, addJob, addPerson, addTask, ask, at, company, names } from './support-copilot.ts';

const { readPlainly } = await import('../services/intelligent/plain-reading.ts');
let c: Awaited<ReturnType<typeof company>>;
before(async () => { c = await company((await start()).platform, signIn, ['Ira Panel', 'Dev Bench']); });
after(closeDb);

test('S6.AC-49 my next interview is not the name of a person', async () => {
  const job = await addJob(c.tenant, { title: 'Harbour Pilot' }), me = c.ids['Ira Panel'], ira = c.panel[0];
  const soon = await addPerson(c.tenant, 'Ottilie Brandt', { on: [[job.id, 'interview']] }), later = await addPerson(c.tenant, 'Casimir Lund', { on: [[job.id, 'interview']] });
  await addInterview(c.tenant, later.apps[0], me, at(6, '11:00'));
  await addInterview(c.tenant, soon.apps[0], me, at(2, '11:00'));
  for (const [said, candidate] of [['my next interview', 'my next interview'], ['who will I interview next', 'next'], ['when is the next interview', 'the next interview']]) {
    const r = await ask(ira, said, { tool: 'interview_facts', args: { candidate, fact: 'when' } });
    assert.match(r.text, /^The interview of Ottilie Brandt is /, said);
  }
  const named = await ask(ira, 'when is the interview of Casimir', { tool: 'interview_facts', args: { candidate: 'Casimir', fact: 'when' } });
  assert.match(named.text, /^The interview of Casimir Lund is /);
});

test('S6.AC-53 the plain rules read these look-ups, and nothing close to them', () => {
  for (const [said, tool, args] of [
    ['show finished interviews', 'list_interviews', { view: 'completed' }], ['which candidates are waiting for feedback', 'list_interviews', { view: 'feedback' }],
    ['how is the data analyst job going', 'recruitment_progress', { job: 'data analyst' }], ['report for the last 30 days', 'recruitment_report', { period: 'last 30 days' }],
    ['rank the candidates for data analyst', 'top_candidates', { job: 'data analyst' }], ['who is the best candidate for the full stack job', 'top_candidates', { job: 'full stack' }],
    ['tell me about the first one', 'candidate_summary', { candidate: 'the first one' }],
  ] as const) {
    const r = readPlainly(said);
    assert.deepEqual([r?.tool, r?.args], [tool, args], said);
  }
  for (const said of ['cancel the finished interviews', 'move the first one to screening', 'send Priya a report for the last 30 days', 'reject the best candidate for the full stack job', 'how is the weather going']) assert.equal(readPlainly(said), null, said);
});

test('S6.AC-44 S6.AC-39 S6.AC-46 details that a real model left out, or copied with a mistake', async () => {
  const job = await addJob(c.tenant, { title: 'Cargo Planner', must_have_skills: ['SQL'] });
  await addPerson(c.tenant, 'Old Hand', { years: 12, on: [[job.id, 'applied']] });
  await addPerson(c.tenant, 'New Hand', { years: 2, on: [[job.id, 'applied']] });
  await addTask(c.tenant, 'Mine to do', at(2, '10:00'), c.ids['Rhea Recruiter']);
  await addTask(c.tenant, 'Free to take', at(2, '10:00'));
  for (const said of ['show my tasks', 'what tasks do i have']) assert.deepEqual(names(await ask(c.recruiter, said, { tool: 'list_tasks', args: {} })), ['Mine to do'], said);
  assert.equal(names(await ask(c.recruiter, 'show tasks', { tool: 'list_tasks', args: {} })).length, 2);
  assert.deepEqual(names(await ask(c.recruiter, 'candidates with moer than 8 yers expereince', { tool: 'find_candidates', args: { years: 'moer than 8 yers' } })), ['Old Hand']);
  process.env.AI_COPILOT_TEXT = 'on';
  const jd = await ask(c.recruiter, 'write a job description for our cargo planner job', { tool: 'write_text', args: { kind: 'job_description', job: 'our cargo planner job' } });
  assert.match(jd.text, /I used your job Cargo Planner/);
});
