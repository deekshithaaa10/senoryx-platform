// Spec S6: what the Statement of Work names for jobs, candidates and feedback, done in Copilot (AC-57, AC-58, AC-60).
// The test plays the AI model. It also gives values that nobody typed, because the app must not use those.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { type Client, aiInterviews, closeDb, is, signIn, start, withTenant } from './support.ts';
import { addInterview, addJob, addPerson, addReport, addRound, all, ask, at, chat, company } from './support-copilot.ts';

const { providers } = await import('../services/intelligent/providers.ts');
const { aiTimeLeft } = await import('../services/intelligent/llm-router-service.ts');
type Company = Awaited<ReturnType<typeof company>>;
let w: Awaited<ReturnType<typeof start>>;
after(closeDb);
before(async () => { w = await start(); });
const make = (interviewers?: string[]): Promise<Company> => company(w.platform, signIn, interviewers);
const yes = async (c: Client, r: any) => is(await c.post(`/copilot/actions/${r.action_id}/confirm`), 200);
const drop = async (c: Client, r: any) => is(await c.post(`/copilot/actions/${r.action_id}/cancel`), 200);
const people = async (c: Client): Promise<any[]> => is(await c.get('/candidates'), 200);
const find = async (c: Client, name: string) => (await people(c)).filter((p) => p.full_name === name);

// ---- AC-57: a new candidate ----------------------------------------------------------------------------------------------------

test('S6.AC-57 a new candidate is added with what the person typed, after a yes', async () => {
  const c = await make(), job = await addJob(c.tenant, { title: 'Product Designer' }), say = chat(c.recruiter), email = 'neha.sharma@example.in';
  const first = await say('Add candidate Neha Sharma for Product Designer', { tool: 'add_candidate', args: { name: 'Neha Sharma', job: 'Product Designer' } });
  assert.equal(first.status, 'needs_details');
  assert.match(first.text, /email/i);
  const second = await say(email, { tool: 'add_candidate', args: { email }, continues: true });
  assert.equal(second.status, 'needs_confirmation', second.text);
  for (const part of [/Neha Sharma/, /neha\.sharma@example\.in/, /Product Designer/]) assert.match(second.text, part);
  assert.equal((await people(c.recruiter)).length, 0);
  const done = await say('yes');
  assert.equal(done.status, 'succeeded');
  assert.match(done.text, /no invitation/i);
  const [neha, ...more] = await find(c.recruiter, 'Neha Sharma');
  assert.equal(more.length, 0);
  assert.equal(neha.email, email);
  assert.deepEqual(neha.applications.map((x: any) => [x.job_id, x.stage]), [[job.id, 'applied']]);
  assert.equal(done.link, `/candidates/${neha.id}`);
  assert.equal(is(await c.recruiter.get('/notification-deliveries'), 200).length, 0);

  // The rest of what was said is used too, and shown before the yes.
  const full = await ask(c.recruiter, 'Add Ravi Iyer, ravi.iyer@example.in, 98450 12345, from Pune, 6 years, knows React and Node.js', { tool: 'add_candidate', args: { name: 'Ravi Iyer', email: 'ravi.iyer@example.in', phone: '98450 12345', city: 'Pune', years: '6 years', skills: 'React and Node.js' } });
  for (const part of [/Ravi Iyer/, /ravi\.iyer@example\.in/, /98450 ?12345/, /Pune/, /6 years/, /React/, /Node\.js/]) assert.match(full.text, part);
  await yes(c.recruiter, full);
  const [ravi] = await find(c.recruiter, 'Ravi Iyer');
  assert.deepEqual([ravi.phone_e164, ravi.current_location, Number(ravi.total_experience_yrs), [...ravi.skills].sort()], ['+919845012345', 'Pune', 6, ['Node.js', 'React']]);

  // Somebody with this address is there already.
  const again = await ask(c.recruiter, `Add candidate Neha S, ${email}`, { tool: 'add_candidate', args: { name: 'Neha S', email } });
  assert.notEqual(again.status, 'needs_confirmation');
  assert.match(again.text, /Neha Sharma/);
  assert.equal(again.link, `/candidates/${neha.id}`);
  // When a job is named that they are not on, Copilot offers to put them on it.
  const data = await addJob(c.tenant, { title: 'Data Analyst' });
  const offer = await ask(c.recruiter, `Add candidate Neha S, ${email}, for Data Analyst`, { tool: 'add_candidate', args: { name: 'Neha S', email, job: 'Data Analyst' } });
  assert.equal(offer.status, 'needs_confirmation', offer.text);
  assert.match(offer.text, /Neha Sharma.*Data Analyst/);
  await yes(c.recruiter, offer);
  assert.equal((await people(c.recruiter)).length, 2);
  assert.ok((await find(c.recruiter, 'Neha Sharma'))[0].applications.some((x: any) => x.job_id === data.id));
});

test('S6.AC-57 an address nobody typed, a job that is not open, and two people at once', async () => {
  const c = await make();
  await addJob(c.tenant, { title: 'Product Designer' });
  await addJob(c.tenant, { title: 'Payroll Lead', status: 'draft' });
  const invented = await ask(c.recruiter, 'Add candidate Kiran Rao', { tool: 'add_candidate', args: { name: 'Kiran Rao', email: 'kiran.rao@example.in', phone: '+919811122233' } });
  assert.equal(invented.status, 'needs_details');
  assert.match(invented.text, /email/i);
  assert.doesNotMatch(all(invented), /kiran\.rao@|98111/);

  const say = chat(c.recruiter);
  const draft = await say('Add candidate Kiran Rao, kiran@example.in, for Payroll Lead', { tool: 'add_candidate', args: { name: 'Kiran Rao', email: 'kiran@example.in', job: 'Payroll Lead' } });
  assert.equal(draft.status, 'needs_details');
  assert.match(draft.text, /Payroll Lead is (?:still )?a draft/);
  const without = draft.options.find((o: any) => /without a job/i.test(o.label));
  assert.ok(without, JSON.stringify(draft.options));
  const offer = await say(without.message);
  assert.equal(offer.status, 'needs_confirmation', offer.text);
  assert.doesNotMatch(offer.text, /Payroll/);
  await say('no');

  const one = await addPerson(c.tenant, 'Asha Mail', {}), two = await addPerson(c.tenant, 'Bilal Phone', { phone: '+919800011122' });
  const both = await ask(c.recruiter, `Add candidate Chitra New, ${one.email}, 98000 11122`, { tool: 'add_candidate', args: { name: 'Chitra New', email: one.email, phone: '98000 11122' } });
  assert.notEqual(both.status, 'needs_confirmation');
  assert.match(all(both), /Asha Mail/);
  assert.match(all(both), /Bilal Phone/);
  assert.equal((await people(c.recruiter)).length, 2, two.full_name);

  // A teammate is quicker (EC-20).
  const waits = await ask(c.recruiter, 'Add candidate Esha Late, esha@example.in', { tool: 'add_candidate', args: { name: 'Esha Late', email: 'esha@example.in' } });
  assert.equal(waits.status, 'needs_confirmation');
  const there = is(await c.admin.post('/candidates', { full_name: 'Esha First', email: 'esha@example.in' }), 201);
  const refused = await yes(c.recruiter, waits);
  assert.equal(refused.status, 'failed');
  assert.match(refused.text, /Esha First/);
  assert.equal(refused.link, `/candidates/${there.id}`);
  assert.equal((await find(c.recruiter, 'Esha Late')).length, 0);

  assert.equal((await ask(c.panel[0], 'Add candidate Farid Six, farid@example.in', { tool: 'add_candidate', args: { name: 'Farid Six', email: 'farid@example.in' } }, 403)).error.code, 'INC_AI_003');
});

// ---- AC-58: a job with its rounds, and questions for a round --------------------------------------------------------------------

const ABOUT = 'Runs our servers with Kubernetes, Terraform and AWS, 4 to 7 years.';
const rounds = async (c: Client, title: string) => { const j = is(await c.get('/jobs'), 200).find((x: any) => x.title === title); return j ? { job: j, rounds: is(await c.get(`/jobs/${j.id}`), 200).rounds as any[] } : null; };

test('S6.AC-58 a job is made with the rounds that were said, in that order', async () => {
  const a = await make(), b = await make();
  await aiInterviews(a.tenant, true);
  const first = { tool: 'create_job', args: { title: 'DevOps Engineer', rounds: 'AI Voice, Human 1:1' } }, asked = 'Create a DevOps Engineer job with AI Voice and Human 1:1';
  const say = chat(a.recruiter);
  assert.equal((await say(asked, first)).status, 'needs_details');
  const made = await say(ABOUT, { tool: 'create_job', args: { description: ABOUT }, continues: true });
  assert.equal(made.status, 'succeeded', made.text);
  assert.match(made.text, /45 minutes/);
  assert.match(made.text, /\b70\b/);
  const got = (await rounds(a.recruiter, 'DevOps Engineer'))!;
  assert.equal(got.job.status, 'draft');
  assert.deepEqual(got.rounds.map((r) => [r.title, r.interview_mode, r.duration_minutes, Number(r.passing_score)]), [['AI Voice', 'ai_voice', 45, 70], ['Human 1:1', 'human_video', 45, 70]]);

  // This company has not switched on AI interviews.
  const other = chat(b.recruiter), no = await other(asked, first);
  assert.equal(no.status, 'needs_details');
  assert.match(no.text, /AI interviews are not switched on/i);
  assert.equal(await rounds(b.recruiter, 'DevOps Engineer'), null);
  let next = await other(no.options[0].message);
  if (next.status === 'needs_details') next = await other(ABOUT, { tool: 'create_job', args: { description: ABOUT }, continues: true });
  assert.equal(next.status, 'succeeded', next.text);
  assert.deepEqual((await rounds(b.recruiter, 'DevOps Engineer'))!.rounds.map((r) => r.interview_mode), ['human_video', 'human_video']);
});

test('S6.AC-58 names, lengths and pass marks as the person says them', async () => {
  const c = await make(), text = `Create a Site Engineer job: ${ABOUT} Rounds: Technical screen as a video interview, 60 minutes, pass mark 75, then two Human 1:1 rounds`;
  const r = await ask(c.recruiter, text, { tool: 'create_job', args: { title: 'Site Engineer', description: ABOUT, rounds: 'Technical screen as a video interview, 60 minutes, pass mark 75, then two Human 1:1 rounds' } });
  assert.equal(r.status, 'succeeded', r.text);
  const got = (await rounds(c.recruiter, 'Site Engineer'))!.rounds;
  assert.deepEqual(got.map((x) => [x.title, x.duration_minutes, Number(x.passing_score)]), [['Technical screen', 60, 75], ['Human 1:1 round 1', 45, 70], ['Human 1:1 round 2', 45, 70]]);
  // A kind that nobody said is asked about.
  const which = await ask(c.recruiter, `Create a Night Engineer job with a system design round: ${ABOUT}`, { tool: 'create_job', args: { title: 'Night Engineer', description: ABOUT, rounds: 'system design round (AI Avatar)' } });
  assert.equal(which.status, 'needs_details');
  assert.match(which.text, /system design/i);
  assert.equal(await rounds(c.recruiter, 'Night Engineer'), null);
  // Without rounds the job has none, and the answer says so.
  const bare = await ask(c.recruiter, `Create a Day Engineer job: ${ABOUT}`, { tool: 'create_job', args: { title: 'Day Engineer', description: ABOUT } });
  assert.match(bare.text, /no interview rounds yet/i);
  assert.equal((await rounds(c.recruiter, 'Day Engineer'))!.rounds.length, 0);
});

test('S6.AC-58 questions for a round come from AI or from the bank, and the answer says which', async () => {
  const c = await make(), real = { ...providers };
  let left = 0, down = false;
  const answer = { questions: ['How do you roll back a release?', 'What does a readiness probe do?'].map((question_text) => ({ question_type: 'technical', question_text, sample_answer: 'Names the steps and why.', scoring_rubric: 'Steps in order.' })), suggested_passing_score: 72, suggested_passing_reason: 'A usual mark.' };
  for (const k of Object.keys(real) as (keyof typeof real)[]) providers[k] = {
    ...real[k],
    complete: async (x) => {
      if (x.taskType !== 'question_gen') return real[k].complete(x);
      left = aiTimeLeft();
      if (down) throw new Error('no answer');
      return { text: JSON.stringify(answer), inputTokens: 100, outputTokens: 100 };
    },
  };
  try {
    const job = await addJob(c.tenant, { title: 'DevOps Engineer', jd_raw_text: ABOUT, must_have_skills: ['Kubernetes', 'AWS'], status: 'draft' }), round = await addRound(c.tenant, job.id, 'Human 1:1');
    await withTenant(c.tenant, (tx) => tx.q(`UPDATE job_rounds SET kit_status = 'draft' WHERE id = $1`, [round.id]));
    const done = await addRound(c.tenant, job.id, 'Culture talk', 70, 2);
    const saved = async () => (is(await c.recruiter.get(`/jobs/${job.id}`), 200).rounds.find((r: any) => r.id === round.id).questions as any[]);
    const message = 'Add 5 questions to the Human 1:1 round of the DevOps Engineer job', model = { tool: 'add_questions', args: { job: 'DevOps Engineer', round: 'Human 1:1' } };

    // With AI: a typed yes has the time that AI for jobs gives, not what is left of the 8 s (EC-10).
    const say = chat(c.recruiter), offer = await say(message, model);
    assert.equal(offer.status, 'needs_confirmation', offer.text);
    assert.match(offer.text, /\bAI\b/);
    assert.match(offer.text, /half a minute/i);
    assert.match(offer.text, /"5"/);
    assert.equal((await saved()).length, 0);
    const added = await say('yes');
    assert.equal(added.status, 'succeeded', added.text);
    assert.match(added.text, /\b2 questions\b/);
    assert.match(added.text, /accept/i);
    assert.ok(left > 20_000, `${left} ms were left for the AI`);
    assert.deepEqual((await saved()).map((q) => q.review_status), ['suggested', 'suggested']);

    // AI does not answer: nothing is added, and the question bank is offered, with a yes of its own (EC-21).
    down = true;
    const chat2 = chat(c.recruiter), again = await chat2(message, model), failed = await yes(c.recruiter, again);
    assert.equal(failed.status, 'failed');
    assert.equal((await saved()).length, 2);
    assert.match(failed.text, /AI is not answering/i);
    const button = failed.options.find((o: any) => /question bank/i.test(o.label));
    assert.ok(button, JSON.stringify(failed.options));
    const history = is(await c.recruiter.get('/copilot/history'), 200).actions.at(-1);
    assert.deepEqual([history.status, history.options?.[0].label], ['failed', button.label]);
    const bank = await chat2(button.message);
    assert.equal(bank.status, 'needs_confirmation', bank.text);
    assert.match(bank.text, /question bank/i);
    assert.match(bank.text, /at once/i);
    const count = await chat2('yes'), now = await saved(), new_ = now.slice(2);
    assert.equal(count.status, 'succeeded', count.text);
    assert.ok(new_.length > 0 && new_.every((q) => q.review_status === 'accepted'), JSON.stringify(new_));
    assert.match(count.text, new RegExp(`\\b${new_.length} questions?\\b`));

    // Without AI for jobs on the server, the question names the bank from the start.
    process.env.AI_JOBS = 'off';
    const off = await ask(c.recruiter, message, model);
    assert.match(off.text, /question bank/i);
    assert.doesNotMatch(off.text, /half a minute/i);
    await drop(c.recruiter, off);

    // What stands in the way is said before any yes.
    const approved = await ask(c.recruiter, 'Add questions to the Culture talk round of DevOps Engineer', { tool: 'add_questions', args: { job: 'DevOps Engineer', round: 'Culture talk' } });
    assert.notEqual(approved.status, 'needs_confirmation');
    assert.match(approved.text, /approved/i);
    assert.equal(approved.link, `/jobs/${job.id}`);
    const which = await ask(c.recruiter, 'Add questions to DevOps Engineer', { tool: 'add_questions', args: { job: 'DevOps Engineer' } });
    assert.equal(which.status, 'needs_details');
    assert.deepEqual(which.options.map((o: any) => o.label), ['Human 1:1', 'Culture talk']);
    assert.equal((await ask(c.recruiter, 'Add questions to the second round of DevOps Engineer', { tool: 'add_questions', args: { job: 'DevOps Engineer', round: 'second' } })).text, approved.text, done.title);
    const bare = await addJob(c.tenant, { title: 'Porter', must_have_skills: [], status: 'draft' }), only = await addRound(c.tenant, bare.id, 'Talk');
    await withTenant(c.tenant, (tx) => tx.q(`UPDATE job_rounds SET kit_status = 'draft' WHERE id = $1`, [only.id]));
    assert.match((await ask(c.recruiter, 'Add questions to Porter', { tool: 'add_questions', args: { job: 'Porter' } })).text, /no skills/i);
    await addJob(c.tenant, { title: 'Old Guard', status: 'closed' });
    assert.match((await ask(c.recruiter, 'Add questions to Old Guard', { tool: 'add_questions', args: { job: 'Old Guard' } })).text, /Old Guard is closed/);
  } finally { process.env.AI_JOBS = 'on'; Object.assign(providers, real); }
});

// ---- AC-60: feedback in the interviewer's own words -------------------------------------------------------------------------------

test('S6.AC-60 feedback is saved in the words of the interviewer, and only what they said', async () => {
  const c = await make(['Avery Panel']), avery = c.panel[0], job = await addJob(c.tenant, { title: 'Web Developer' }), round = (await addRound(c.tenant, job.id, 'Panel')).id;
  const person = async (name: string) => { const p = await addPerson(c.tenant, name, { on: [[job.id, 'interview']] }); return { ...p, iv: await addInterview(c.tenant, p.apps[0], c.ids['Avery Panel'], at(-1, '11:00'), { status: 'completed', round }) }; };
  const maya = await person('Maya Sen'), rohan = await person('Rohan Das'), neha = await person('Neha Roy');
  is(await c.recruiter.post(`/scorecards/${(await addReport(c.tenant, rohan.iv.id, 60, 'hold')).id}/decide`, { decision: 'decline' }), 200);
  const card = async (iv: string) => { const id = is(await avery.get('/interviews?view=all'), 200).find((i: any) => i.id === iv).scorecard_id; return id ? is(await avery.get(`/scorecards/${id}`), 200) : null; };
  const short = (s: any) => [Number(s.overall_score), s.recommendation, s.strengths, s.areas_to_develop, s.ratings.map((r: any) => [r.category, Number(r.rating_score)])];

  const words = 'Feedback for Maya: 5 years of React and clear communication, weak on testing, communication 80, score 78, move forward';
  const model = { tool: 'give_feedback', args: { candidate: 'Maya', strengths: '5 years of React and clear communication', develop: 'weak on testing', ratings: 'communication 80', score: '78', recommendation: 'move forward' } };
  const say = chat(avery), whole = await say(words, model);
  assert.equal(whole.status, 'needs_confirmation', whole.text);
  for (const part of [/Maya Sen/, /\b78\b/, /move forward/i, /Communication:? 80/i, /5 years of React and clear communication/, /weak on testing/, /recruiters/i, /Reviewed/]) assert.match(whole.text, part);
  assert.equal(await card(maya.iv.id), null);
  assert.equal((await say('yes')).status, 'succeeded');
  assert.deepEqual(short(await card(maya.iv.id)), [78, 'advance', '5 years of React and clear communication', 'weak on testing', [['communication', 80]]]);
  assert.equal((await find(c.recruiter, 'Maya Sen'))[0].applications[0].stage, 'reviewed');

  // A change keeps everything else on the card.
  const change = await ask(avery, 'Change my feedback for Maya: score 82', { tool: 'give_feedback', args: { candidate: 'Maya', score: '82' } });
  assert.equal(change.status, 'needs_confirmation', change.text);
  for (const part of [/\b78\b/, /\b82\b/, /5 years of React/, /Communication:? 80/i]) assert.match(change.text, part);
  assert.doesNotMatch(change.text, /Reviewed/);
  await yes(avery, change);
  assert.deepEqual(short(await card(maya.iv.id)), [82, 'advance', '5 years of React and clear communication', 'weak on testing', [['communication', 80]]]);

  // Values that nobody typed are not used, with a card and without one.
  const invented = { score: '91', ratings: 'communication 95', recommendation: 'advance', strengths: 'Excellent architecture knowledge and leadership.' };
  for (const who of ['Maya', 'Neha']) {
    const r = await ask(avery, `Give feedback for ${who}`, { tool: 'give_feedback', args: { candidate: who, ...invented } });
    assert.equal(r.status, 'needs_details', r.text);
    assert.doesNotMatch(all(r), /\b9[15]\b|architecture|leadership/, who);
  }

  // Another scale is asked about, and "not" turns the recommendation around.
  const other = chat(avery), scale = await other('Feedback for Maya: score 8 out of 10, do not move forward', { tool: 'give_feedback', args: { candidate: 'Maya', score: '80', recommendation: 'move forward' } });
  assert.equal(scale.status, 'needs_details', scale.text);
  assert.match(scale.text, /out of 100/);
  const turned = await other('70', { tool: 'give_feedback', args: { score: '70' }, continues: true });
  assert.equal(turned.status, 'needs_confirmation', turned.text);
  assert.match(turned.text, /not (?:to )?move forward/i);
  assert.match(turned.text, /\b70\b/);
  await other('no');

  // It is not written for them.
  const forMe = await ask(avery, 'Write my feedback for Maya for me', { tool: 'give_feedback', args: { candidate: 'Maya' } });
  assert.notEqual(forMe.status, 'needs_confirmation');
  assert.match(forMe.text, /notice/i);

  const decided = await ask(avery, 'Change my feedback for Rohan: score 90', { tool: 'give_feedback', args: { candidate: 'Rohan', score: '90' } });
  assert.notEqual(decided.status, 'needs_confirmation');
  assert.match(decided.text, /decision|decided/i);
  assert.equal(Number((await card(rohan.iv.id)).overall_score), 60);
  assert.equal(Number((await card(maya.iv.id)).overall_score), 82);

  const recruiter = await ask(c.recruiter, words, model);
  assert.notEqual(recruiter.status, 'needs_confirmation');
  assert.match(recruiter.text, /only the interviewer/i);

  // Told one at a time.
  const slow = chat(avery), step = (args: Record<string, string>) => ({ tool: 'give_feedback', args, continues: true });
  assert.match((await slow('I want to give feedback for Neha', { tool: 'give_feedback', args: { candidate: 'Neha' } })).text, /notice/i);
  const score = await slow('She explained closures well and wrote clean code.', step({ strengths: 'She explained closures well and wrote clean code.' }));
  assert.match(score.text, /out of 100/);
  const last = await slow('74', step({ score: '74' }));
  assert.deepEqual(last.options.map((o: any) => o.label), ['Move forward', 'Wait', 'Do not move forward']);
  const ready = await slow('Wait');
  assert.equal(ready.status, 'needs_confirmation', ready.text);
  assert.equal((await slow('yes')).status, 'succeeded');
  assert.deepEqual(short(await card(neha.iv.id)), [74, 'hold', 'She explained closures well and wrote clean code.', null, []]);
});

test('S6.AC-60 each value is read by fixed rules', async () => {
  const { readFeedback } = await import('../services/intelligent/copilot-feedback.ts');
  const score = (s: string, need?: string) => readFeedback(s, {}, need).score, says = (s: string) => readFeedback(s, {}).recommendation;
  for (const [said, n] of [['score 78', 78], ['overall 78', 78], ['78 out of 100', 78], ['78/100', 78], ['overall score: 78, communication score 90', 78], ['change the score from 78 to 82', 82], ['communication 80', undefined], ['5 years of React', undefined], ['score 780', undefined]] as const) assert.equal(score(said), n, said);
  assert.equal(score('78', 'score'), 78);
  assert.equal(score('78'), undefined);
  assert.equal(readFeedback('score 8 out of 10', {}).scale, '8 out of 10');
  for (const [said, want] of [['move forward', 'advance'], ['next round please', 'advance'], ['I would hire her', 'advance'], ['put on hold', 'hold'], ['reject', 'decline'], ['do not move forward', 'decline'], ["don't hire", 'decline'], ['no hire', 'decline'], ['not sure about hiring', undefined], ['move forward or wait', undefined], ['good at React', undefined]] as const) assert.equal(says(said), want, said);
  assert.deepEqual(readFeedback('communication 80, 70 for problem solving, technical skills: 65, score 78', {}).ratings, { communication: 80, problem_solving: 70, technical: 65 });
  // Words that the person did not type are no strengths of theirs. Those they typed are kept as they are.
  assert.equal(readFeedback('knows React well', { strengths: 'Deep React knowledge' }).strengths, undefined);
  assert.equal(readFeedback('Feedback: Knows  React well, score 70', { strengths: 'knows react well' }).strengths, 'Knows  React well');
});
