// Spec S6: mistakes that a real AI model or the first run of these actions brought to light, each with the question that showed it.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { aiInterviews, closeDb, is, signIn, start, withTenant } from './support.ts';
import { addInterview, addJob, addPerson, addReport, addRound, ask, at, chat, company, names } from './support-copilot.ts';

const { meant } = await import('../services/intelligent/copilot-reading.ts');
const { readRounds } = await import('../services/intelligent/copilot-hiring.ts');
const { readFeedback } = await import('../services/intelligent/copilot-feedback.ts');
const { askedWords } = await import('../services/intelligent/copilot-evidence.ts');
const { readPlainly } = await import('../services/intelligent/plain-reading.ts');
let w: Awaited<ReturnType<typeof start>>;
after(closeDb);
before(async () => { w = await start(); });

test('S6.AC-60 a request to write the feedback asks for the words of the interviewer', () => {
  const draft = { tool: 'write_text', args: { kind: 'advice', candidate: 'Aarav' } };
  for (const said of ['write my feedback for Aarav for me', 'please fill in my scorecard for Aarav']) assert.deepEqual(meant(draft, said, 'interviewer'), { tool: 'give_feedback', args: { candidate: 'Aarav' } }, said);
  for (const said of ['how do I write my feedback well', 'write a polite message to Aarav']) assert.equal(meant(draft, said, 'interviewer').tool, 'write_text', said);
});

test('S6.AC-60 a recruiter hears who led the interview that waits for feedback', async () => {
  const c = await company(w.platform, signIn, ['Ira First', 'Omar Next']), job = await addJob(c.tenant, { title: 'Web Developer' }), round = (await addRound(c.tenant, job.id, 'Panel')).id;
  const p = await addPerson(c.tenant, 'Tara Bose', { on: [[job.id, 'interview']] });
  const old = await addInterview(c.tenant, p.apps[0], c.ids['Omar Next'], at(-5, '11:00'), { status: 'completed', round });
  await addReport(c.tenant, old.id, 80, 'advance');
  await addInterview(c.tenant, p.apps[0], c.ids['Ira First'], at(-1, '11:00'), { status: 'completed', round });
  await addInterview(c.tenant, p.apps[0], c.ids['Omar Next'], at(2, '11:00'), { round });
  const r = await ask(c.recruiter, 'feedback for Tara: good communication, score 80, move forward', { tool: 'give_feedback', args: { candidate: 'Tara', strengths: 'good communication', score: '80', recommendation: 'move forward' } });
  assert.match(r.text, /Ira First/);
  assert.doesNotMatch(r.text, /Omar/);
});

test('S6.AC-61 a kind of question counts only when it was said, and is found by itself', async () => {
  const { jordan, north } = w;
  await withTenant(north, async (tx) => {
    for (const [skills, text, kind] of [[['Kotlin'], 'What does a coroutine do?', 'technical'], [['Kotlin'], 'Tell me about a Kotlin project.', 'behavioral'], [['System Design'], 'Draw a chat service.', 'system_design'], [['Security'], 'Design a login service.', 'system_design']] as const) await tx.q(`INSERT INTO question_bank (tenant_id, question_type, skill_tags, question_text, sample_answer) VALUES ($1,$2,$3,$4,'A short answer.')`, [north, kind, skills, text]);
  });
  const bank: any[] = is(await jordan.get('/question-bank'), 200), look = (message: string, args: Record<string, string>) => ask(jordan, message, { tool: 'list_questions', args });
  assert.equal(names(await look('show me Kotlin questions', { search: 'Kotlin', type: 'technical' })).length, 2);
  const kind = bank.filter((q) => q.question_type === 'system_design').map((q) => q.question_text).sort();
  for (const args of [{ search: 'system design' }, { type: 'system design' }, { search: 'any system design', type: 'system design' }]) assert.deepEqual(names(await look('any system design questions in the question bank?', args as any)).sort(), kind);
  assert.deepEqual(names(await look('questions about coroutines', { search: 'coroutines' })), ['What does a coroutine do?']);
});

test('S6.AC-58 what names the kind of a round is not part of its name', () => {
  for (const [said, title] of [['Technical screen as a video interview', 'Technical screen'], ['Final talk by video call', 'Final talk'], ['Coding (Human 1:1)', 'Coding']]) assert.deepEqual(readRounds(said, said), [{ title, mode: 'human_video' }], said);
});

test('S6.AC-44 paused jobs may also be called jobs on hold', async () => {
  const c = await company(w.platform, signIn); await addJob(c.tenant, { title: 'Night Guard', status: 'paused' }); await addJob(c.tenant, { title: 'Web Developer' });
  const r = await ask(c.recruiter, 'which jobs are on hold', { tool: 'list_jobs', args: { status: 'paused' } });
  assert.deepEqual(names(r), ['Night Guard']);
  assert.doesNotMatch(r.text, /could not use/);
});

test('S6.AC-40 interviews done by a teammate are a list of interviews', () => {
  const said = 'interviews done by Avery this month', gave = { tool: 'show_activity', args: { day: 'this month', person: 'Avery' } };
  assert.deepEqual(meant(gave, said, 'recruiter'), { tool: 'list_interviews', args: { view: 'completed', day: 'this month', person: 'Avery' } });
  assert.equal(meant(gave, 'what did Avery do this month', 'recruiter').tool, 'show_activity');
});

// ---- What the review of the new actions found ---------------------------------------------------------------
const human = 'human_video', ai = 'ai_voice', rounds = (said: string) => readRounds(said, said);
const ABOUT = 'Runs our servers with Kubernetes, Terraform and AWS, 4 to 7 years.';
const make = (title: string, said: string) => ({ tool: 'create_job', args: { title, description: ABOUT, ...(said && { rounds: said }) } });
const saved = async (c: any, title: string) => { const j = is(await c.recruiter.get('/jobs'), 200).find((x: any) => x.title === title); return is(await c.recruiter.get(`/jobs/${j.id}`), 200).rounds.map((r: any) => [r.title, r.interview_mode, r.duration_minutes, Number(r.passing_score)]); };

test('S6.AC-58 HR is the name of a round, and no hour', () => {
  assert.deepEqual(rounds('one technical round and one HR round'), [{ title: 'Technical round' }, { title: 'HR round' }]);
  assert.deepEqual(rounds('technical video round, 1 HR video round'), [{ title: 'Technical round', mode: human }, { title: 'HR round', mode: human }]);
  assert.deepEqual(rounds('technical 1 hr, then an HR round with a person for 30 mins'), [{ title: 'Technical', minutes: 60 }, { title: 'HR round', mode: human, minutes: 30 }]);
});

test('S6.AC-58 the numbers in Human 1:1 are no pass mark, and one on one is the same kind', () => {
  assert.deepEqual(rounds('AI Voice pass mark 60 and Human 1:1 pass mark 80'), [{ mode: ai, mark: 60 }, { mode: human, mark: 80 }]);
  for (const said of ['one on one', '1-on-1 round', 'one to one interview', 'Human 1:1', '1:1 round']) assert.deepEqual(rounds(said), [{ mode: human }], said);
  assert.deepEqual(rounds('technical with 75% passing'), [{ title: 'Technical', mark: 75 }]);
});

test('S6.AC-58 a number of rounds, and what is said about all of them', () => {
  assert.deepEqual(rounds('2 rounds: technical and HR'), [{ title: 'Technical' }, { title: 'HR' }]);
  assert.deepEqual(rounds('3 rounds of 45 minutes each'), [{ minutes: 45 }, { minutes: 45 }, { minutes: 45 }]);
  assert.deepEqual(rounds('three Human 1:1 rounds of 45 minutes each'), Array(3).fill({ mode: human, minutes: 45 }));
  for (const said of ['technical and HR rounds, both human', 'human interviews: technical and HR', 'technical and HR rounds both on video']) assert.deepEqual(rounds(said), [{ title: 'Technical', mode: human }, { title: 'HR', mode: human }], said);
  assert.deepEqual(rounds('60 min each: technical, HR'), [{ minutes: 60, title: 'Technical' }, { minutes: 60, title: 'HR' }]);
  assert.deepEqual(rounds('only one round, human'), [{ mode: human }]);
});

test('S6.AC-58 rounds that are spoken without commas, and lengths in words', () => {
  assert.deepEqual(rounds('first round AI voice second round human'), [{ mode: ai }, { mode: human }]);
  assert.deepEqual(rounds('round 1 technical 45 min round 2 HR 30 min'), [{ title: 'Technical', minutes: 45 }, { title: 'HR', minutes: 30 }]);
  for (const [said, minutes] of [['one and a half hours', 90], ['1.5 hours', 90], ['1 hour 15 minutes', 75], ['half an hour', 30], ['an hour', 60]] as const) assert.deepEqual(rounds(`technical round with a person for ${said}`), [{ title: 'Technical round', mode: human, minutes }], said);
});

test('S6.AC-58 one answer may name a kind for each round', async () => {
  const c = await company(w.platform, signIn);
  await aiInterviews(c.tenant, true);
  for (const [title, args] of [['Kind One', {}], ['Kind Two', { rounds: 'technical is a person and HR is AI voice' }]] as const) {
    const say = chat(c.recruiter), said = 'technical round 60 minutes, HR round 30 minutes';
    assert.match((await say(`Create a ${title} job with ${said}. ${ABOUT}`, make(title, said))).text, /"Technical round" and "HR round"/);
    await say('technical is a person and HR is AI voice', { tool: 'create_job', args, continues: true });
    assert.deepEqual(await saved(c, title), [['Technical round', human, 60, 70], ['HR round', ai, 30, 70]]);
  }
});

test('S6.AC-58 a number that does not fit the rounds is asked about, and a title is no round', async () => {
  const c = await company(w.platform, signIn);
  const r = await ask(c.recruiter, `Create a Count job with 3 rounds: technical and HR, both human. ${ABOUT}`, make('Count', '3 rounds: technical and HR, both human'));
  assert.match(r.text, /You said 3 rounds, and I read 2: Technical and HR/);
  assert.ok(!is(await c.recruiter.get('/jobs'), 200).some((j: any) => j.title === 'Count'));
  await ask(c.recruiter, `create a job for ai voice engineer. ${ABOUT}`, make('AI Voice Engineer', ''));
  assert.deepEqual(await saved(c, 'AI Voice Engineer'), []);
});

test('S6.AC-57 a phone number ends before the years, and only what was said is saved', async () => {
  const c = await company(w.platform, signIn), add = (message: string, args: Record<string, string>) => ask(c.recruiter, message, { tool: 'add_candidate', args: { name: 'Ravi Iyer', email: 'ravi@mail.example', ...args } });
  const both = await add('Add candidate Ravi Iyer ravi@mail.example 91234 56789 12 years experience', { phone: '91234 56789', years: '12 years' });
  assert.match(both.text, /\+919123456789, 12 years/);
  const range = await add('Add candidate Ravi Iyer, ravi@mail.example, 2-3 years', { years: '2-3 years' });
  assert.match(range.text, /could not read "2-3 years"/);
  assert.match((await add('Add candidate Ravi Iyer, ravi@mail.example, 3 years 6 months', { years: '3 years 6 months' })).text, /3\.5 years/);
  assert.doesNotMatch((await add('Add candidate Ravi Iyer, ravi@mail.example, 6 years', { years: '6 years', city: 'Chennai', skills: 'Java' })).text, /Chennai|Java/);
});

test('S6.AC-57 details of one person do not go on to the next one', async () => {
  const c = await company(w.platform, signIn), say = chat(c.recruiter);
  await say('Add candidate Ravi Iyer, ravi@mail.example, 6 years', { tool: 'add_candidate', args: { name: 'Ravi Iyer', email: 'ravi@mail.example', years: '6 years' } });
  const r = await say('also add Kiran Rao', { tool: 'add_candidate', args: { name: 'Kiran Rao' }, continues: true });
  assert.match(r.text, /email address of Kiran Rao/);
  assert.match((await say('kiran@mail.example', { tool: 'add_candidate', args: { email: 'kiran@mail.example' }, continues: true })).text, /Add Kiran Rao[^]*kiran@mail\.example\.$/);
});

test('S6.AC-58 a topic for AI questions is named as not used', async () => {
  const c = await company(w.platform, signIn), job = await addJob(c.tenant, { title: 'DevOps Engineer', status: 'draft' }), round = await addRound(c.tenant, job.id, 'Technical');
  await withTenant(c.tenant, (tx) => tx.q(`UPDATE job_rounds SET kit_status = 'draft' WHERE id = $1`, [round.id]));
  for (const said of ['Add 5 Terraform questions to the technical round of DevOps Engineer', 'Add questions about Terraform to the technical round of DevOps Engineer']) assert.match((await ask(c.recruiter, said, { tool: 'add_questions', args: { job: 'DevOps Engineer', round: 'technical' } })).text, /could not use [^.]*"Terraform"/, said);
});

test('S6.AC-60 numbers on another scale and numbers of something else are no ratings', () => {
  const read = (said: string) => { const { ratings, odd, score } = readFeedback(said, {}); return { ratings, odd, score }; };
  assert.deepEqual(read('8/10 for communication and 7 out of 10 in coding'), { ratings: {}, odd: ['8/10 for communication', '7 out of 10 in coding'], score: undefined });
  for (const said of ['technical 5 years of React', 'coding: 2 of 3 solved', 'scored 3 of 5', 'communication 75-80']) assert.deepEqual(read(said), { ratings: {}, odd: [], score: undefined }, said);
  assert.deepEqual(read('communication was 80 but technical only 60').ratings, { communication: 80, technical: 60 });
  assert.deepEqual(read('technical 60 communication 80 problem solving 70').ratings, { technical: 60, communication: 80, problem_solving: 70 });
  assert.deepEqual(read('60 technical, 80 communication').ratings, { technical: 60, communication: 80 });
  assert.deepEqual(read('communication and technical both 80').ratings, { communication: 80, technical: 80 });
  assert.deepEqual(read('communication and technical 80'), { ratings: { technical: 80 }, odd: ['communication'], score: undefined });
});

test('S6.AC-60 a score inside what was strong is about the work', () => {
  const told = (said: string, strengths: string) => { const f = readFeedback(said, { strengths }); return [f.score, f.strengths, f.ratings]; };
  assert.deepEqual(told('improved the Lighthouse score to 95 at her last company, move forward', 'improved the Lighthouse score to 95 at her last company'), [undefined, 'improved the Lighthouse score to 95 at her last company', {}]);
  assert.deepEqual(told('She scored 85 in our coding assignment, score 70', 'scored 85 in our coding assignment'), [70, 'scored 85 in our coding assignment', {}]);
  assert.deepEqual(told('explains hooks clearly, score 78', 'explains hooks clearly, score 78'), [78, 'explains hooks clearly', {}]);
  for (const [said, score] of [["I'd give 75 overall", 75], ['the score is 80', 80], ['score 75 to 80', undefined], ['she scored 90 in the coding test', undefined]] as const) assert.equal(readFeedback(said, {}).score, score, said);
});

test('S6.AC-60 a pause, a question and a doubt are no recommendation', () => {
  for (const said of ['wait, let me check my notes', 'hold on', 'should I move forward?', 'I refuse to move forward', 'unfit to hire', 'hardly a hire', 'I am against hiring', 'why not move forward', 'I would hesitate to hire', 'we talked about SQL in the next round']) assert.equal(readFeedback(said, {}).recommendation, undefined, said);
  for (const [said, is] of [['wait', 'hold'], ['keep on hold', 'hold'], ['move forward', 'advance'], ['next round', 'advance'], ['do not move forward', 'decline']] as const) assert.equal(readFeedback(said, {}).recommendation, is, said);
});

test('S6.AC-60 the interview that is meant', async () => {
  const c = await company(w.platform, signIn, ['Avery Panel']), avery = c.panel[0], job = await addJob(c.tenant, { title: 'Web Developer' }), first = (await addRound(c.tenant, job.id, 'Screening')).id, second = (await addRound(c.tenant, job.id, 'Panel', 70, 2)).id;
  const held = async (name: string, days: number, round: string, p?: any) => { const who = p ?? await addPerson(c.tenant, name, { on: [[job.id, 'interview']] }); return { who, i: await addInterview(c.tenant, who.apps[0], c.ids['Avery Panel'], at(days, '11:00'), { status: 'completed', round }) }; };
  const rohan = await held('Rohan Das', -8, first), later = await held('', -1, second, rohan.who), give = (args: Record<string, string>, more = {}) => ({ tool: 'give_feedback', args, ...more });
  await addReport(c.tenant, rohan.i.id, 61, 'hold', 'Careful with names and types.');

  // "Correct answers" is praise and changes nothing that was given before.
  const praise = await ask(avery, 'Feedback for Rohan: gave correct answers on React, score 78, move forward', give({ candidate: 'Rohan', strengths: 'gave correct answers on React' }));
  assert.match(praise.text, /^Save your feedback for Rohan Das, Panel/);
  assert.match((await ask(avery, 'Change my feedback for Rohan: score 65', give({ candidate: 'Rohan' }))).text, /^Change your feedback for Rohan Das, Screening[^]*Score 65 out of 100 \(it was 61\)/);
  // A round that is named counts, whichever interview is the latest.
  await addReport(c.tenant, later.i.id, 75, 'advance', 'Strong on hooks and state.');
  assert.match((await ask(avery, 'Change my screening feedback for Rohan: score 65', give({ candidate: 'Rohan' }))).text, /Screening for Web Developer[^]*it was 61/);
  assert.match((await ask(avery, 'Change my feedback for Rohan: score 65', give({ candidate: 'Rohan' }))).text, /Panel for Web Developer[^]*it was 75/);
  const other = await ask(avery, 'Change my culture round feedback for Rohan: score 65', give({ candidate: 'Rohan' }));
  assert.match(other.text, /Which interview/);
  assert.equal(other.options.length, 2);

  // To change feedback without a name means one that was given, and never the interview that waits.
  await held('Neha Roy', -1, second);
  const say = chat(avery);
  await say('What feedback did I give Rohan?', { tool: 'interview_facts', args: { candidate: 'Rohan', fact: 'my_feedback' } });
  assert.match((await say('change my feedback: score 82', give({}))).text, /^Change your feedback for Rohan Das/);
  // Somebody else was talked about, so it is asked who is meant.
  const unsure = chat(avery);
  await unsure('What feedback did I give Rohan?', { tool: 'interview_facts', args: { candidate: 'Rohan', fact: 'my_feedback' } });
  assert.match((await unsure('feedback: knows SQL joins well, score 60, wait', give({ strengths: 'knows SQL joins well' }))).text, /Who is your feedback about/);
});

test('S6.AC-60 values of one person do not go on to the next one', async () => {
  const c = await company(w.platform, signIn, ['Avery Panel']), job = await addJob(c.tenant, { title: 'Web Developer' }), round = (await addRound(c.tenant, job.id, 'Panel')).id;
  for (const name of ['Maya Sen', 'Neha Roy']) { const p = await addPerson(c.tenant, name, { on: [[job.id, 'interview']] }); await addInterview(c.tenant, p.apps[0], c.ids['Avery Panel'], at(-1, '11:00'), { status: 'completed', round }); }
  const say = chat(c.panel[0]);
  await say('Feedback for Maya: explains hooks clearly, weak on testing, communication 80, score 78, move forward', { tool: 'give_feedback', args: { candidate: 'Maya', strengths: 'explains hooks clearly', develop: 'weak on testing' } });
  const r = await say('Now feedback for Neha: knows SQL joins well, score 60, wait', { tool: 'give_feedback', args: { candidate: 'Neha', strengths: 'knows SQL joins well' }, continues: true });
  assert.match(r.text, /Neha Roy[^]*To develop: nothing\. No ratings by skill\./);
});

test('S6.AC-59 a bookmark without a time, a named round and a period', async () => {
  const c = await company(w.platform, signIn, ['Avery Panel']), job = await addJob(c.tenant, { title: 'Web Developer' }), p = await addPerson(c.tenant, 'Rohan Das', { on: [[job.id, 'interview']] });
  const held: any[] = [];
  for (const [n, title] of ['Screening', 'Panel'].entries()) held.push(await addInterview(c.tenant, p.apps[0], c.ids['Avery Panel'], at(-9 + n, '11:00'), { status: 'completed', round: (await addRound(c.tenant, job.id, title, 70, n + 1)).id }));
  await withTenant(c.tenant, async (tx) => {
    for (const [ms, note] of [[null, 'Ask about the offer'], [300_000, 'Slow pages']]) await tx.q('INSERT INTO interview_bookmarks (tenant_id, interview_id, timestamp_ms, note) VALUES ($1,$2,$3,$4)', [c.tenant, held[0].id, ms, note]);
    for (const [n, text] of ['I wrote the tests first.', 'I skipped the tests on that page.'].entries()) await tx.q(`INSERT INTO interview_transcript_segments (tenant_id, interview_id, sequence_no, speaker_role, speaker_name, start_ms, end_ms, transcript_text) VALUES ($1,$2,1,'candidate','Rohan Das',60000,69000,$3)`, [c.tenant, held[n].id, text]);
  });
  for (const [n, i] of held.entries()) await addReport(c.tenant, i.id, 61 + n * 14, 'hold');
  const look = (message: string, args: Record<string, string>, left_out: string[] = []) => ask(c.recruiter, message, { tool: 'candidate_facts', args: { candidate: 'Rohan', ...args }, left_out });

  assert.deepEqual((await look('Show the bookmarks from Rohan', { fact: 'bookmarks' })).items.map((x: any) => [x.title, x.detail.split(',')[0]]), [['Slow pages', 'minute 5'], ['Ask about the offer', 'added after the interview']]);
  const said = await look('What did Rohan say about testing in the screening round?', { fact: 'transcript', words: 'testing' }, ['screening round']);
  assert.deepEqual(names(said), ['I wrote the tests first.']);
  assert.doesNotMatch(said.text, /could not use/);
  assert.equal(names(await look('What did Rohan say about testing?', { fact: 'transcript', words: 'testing' })).length, 2);
  const rated = await look('How was Rohan rated in the screening round last week?', { fact: 'ratings' }, ['last week']);
  assert.match(rated.text, /61 for Screening\.[^]*could not use "last week"/);
  assert.doesNotMatch(rated.text, /75/);
  assert.match((await look('How was Rohan rated in the culture round?', { fact: 'ratings' })).text, /could not use "culture round"/);
  assert.deepEqual([askedWords('What did Maya say about her last job?', 'her last job', 'Maya'), askedWords("What was Maya's answer to the caching question?", 'caching question', 'Maya')], [['job'], ['caching']]);
});

test('S6.AC-61 the message that is meant, and the way it goes out', async () => {
  const { jordan } = w, m = { tool: 'team_facts', args: { fact: 'messages' } };
  assert.match((await ask(jordan, 'Do reminders about overdue feedback go out by email?', m)).text, /overdue feedback/);
  const bounce = (await ask(jordan, 'Do we get an alert when an invitation bounces?', m)).text;
  assert.match(bounce, /did not arrive/);
  assert.doesNotMatch(bounce, /invitation to an interview/);
  const two = (await ask(jordan, 'Do invitations and reminders go out by WhatsApp?', m)).text;
  assert.match(two, /invitation to an interview[^]*reminder one hour before/);
  const say = chat(jordan);
  await say('Do invitations go out by WhatsApp?', m);
  assert.match((await say('And the alert for interview conflicts?', { ...m, continues: true })).text, /^(?:Yes|No), the alert about interviews at the same time/);
});

test('S6.AC-61 invoices in the state that was asked for, and a period that is not used', async () => {
  const c = await company(w.platform, signIn), look = (message: string, fact: string) => ask(c.admin, message, { tool: 'company_facts', args: { fact } });
  await withTenant(c.tenant, async (tx) => { for (const [no, state] of [['A-1', 'failed'], ['A-2', 'pending'], ['A-3', 'paid']]) await tx.q(`INSERT INTO invoices_inr (tenant_id, invoice_number, subtotal_inr, gst_inr, total_inr, status) VALUES ($1,$2,10000,1800,11800,$3)`, [c.tenant, no, state]); });
  const unpaid = await look('Do we have unpaid invoices?', 'invoices');
  assert.deepEqual(names(unpaid).sort(), ['A-1', 'A-2']);
  assert.match(unpaid.text, /3 invoices\. 1 is not paid yet[^]*payment of 1[^]*failed/);
  assert.deepEqual(names(await look('Show failed invoices', 'invoices')), ['A-1']);
  assert.equal(names(await look('Show our invoices', 'invoices')).length, 3);
  for (const [said, fact] of [['Show invoices from last month', 'invoices'], ['How much did we spend on AI last month?', 'spending']]) assert.match((await look(said, fact)).text, /could not use "last month"/, said);
  assert.doesNotMatch((await look('How much did we spend on AI this month?', 'spending')).text, /could not use/);
});

test('S6.AC-61 how hard a question is, and words beside the skill', async () => {
  const c = await company(w.platform, signIn);
  await withTenant(c.tenant, async (tx) => { for (const [level, text] of [['hard', 'How does Kotlin cancel a coroutine?'], ['easy', 'What is a Kotlin data class?']]) await tx.q(`INSERT INTO question_bank (tenant_id, question_type, difficulty, skill_tags, question_text, sample_answer) VALUES ($1,'technical',$2,'{Kotlin}',$3,'A short answer.')`, [c.tenant, level, text]); });
  const look = (message: string, search: string) => ask(c.recruiter, message, { tool: 'list_questions', args: { search } });
  assert.deepEqual(names(await look('Show hard Kotlin questions', 'hard Kotlin')), ['How does Kotlin cancel a coroutine?']);
  assert.deepEqual(names(await look('Show easy Kotlin questions', 'Kotlin')), ['What is a Kotlin data class?']);
  assert.deepEqual(names(await look('Kotlin questions about data classes', 'Kotlin data class')), ['What is a Kotlin data class?']);
  assert.match((await look('Kotlin questions about recursion', 'Kotlin recursion')).text, /no questions about Kotlin with "recursion"/);
});

test('S6.AC-61 the plain rules know unpaid invoices, and no person is called yesterday', () => {
  assert.deepEqual(readPlainly('show unpaid invoices'), { tool: 'company_facts', args: { fact: 'invoices' } });
  assert.equal(readPlainly('show the bookmarks from yesterday'), null);
});

// Four questions that nobody had tried before. Each got an answer beside the question, or half of one.
test('S6.AC-44 jobs without interviews are no jobs without applicants', async () => {
  const gave = { tool: 'list_jobs', args: { status: 'no applicants' } };
  assert.deepEqual(meant(gave, 'jobs with no interviews planned', 'recruiter').args, {});
  for (const said of ['jobs with no applicants', 'which jobs has nobody applied for', 'jobs without any candidates', 'jobs no one applied to', 'empty jobs', 'jobs with zero resumes']) assert.deepEqual(meant(gave, said, 'recruiter').args, gave.args, said);
  const c = await company(w.platform, signIn); await addJob(c.tenant, { title: 'Night Guard' });
  const r = await ask(c.recruiter, 'jobs with no interviews planned', { ...gave, left_out: ['no interviews planned'] });
  assert.doesNotMatch(r.text, /without any applicant/);
  assert.match(r.text, /no interviews planned/);
  // Also when the AI model does not admit that it left something out.
  assert.match((await ask(c.recruiter, 'jobs with no interviews planned', gave)).text, /no interviews planned/);
  // Nor when it adds a look-up that knows the word "planned".
  assert.match((await ask(c.recruiter, 'jobs with no interviews planned', { ...gave, also: [{ tool: 'list_interviews', args: { view: 'upcoming' } }], left_out: ['no interviews planned'] })).text, /could not use "no interviews planned"/);
  assert.match((await ask(c.recruiter, 'jobs with no applicants', gave)).text, /1 job without any applicant/);
});

test('S6.AC-49 who a teammate is', async () => {
  const c = await company(w.platform, signIn, ['Ira Panel']), summary = { tool: 'candidate_summary', args: { candidate: 'Ira' } };
  const r = await ask(c.recruiter, 'who is Ira', summary);
  assert.match(r.text, /Ira Panel is on your team, not a candidate/);
  assert.match(r.text, /interviewer/);
  assert.match(r.text, /panel0@/);
  assert.equal(r.status, 'succeeded');
  const p = await addPerson(c.tenant, 'Ira Bose', {});
  assert.match((await ask(c.recruiter, 'who is Ira', summary)).text, new RegExp(p.full_name));
});

test('S6.AC-49 whether a person fits a job is about what they know', () => {
  const gave = { tool: 'candidate_facts', args: { candidate: 'Vikram', fact: 'results' } };
  for (const said of ['does Vikram fit the full stack job', 'is Vikram suitable for the full stack job', 'is Vikram a good match for the full stack role']) assert.equal(meant(gave, said, 'recruiter').args.fact, 'background', said);
  for (const said of ['did Vikram pass', 'should I hire Vikram', 'does the interviewer think Vikram fits the job', 'what score says that Vikram fits the job']) assert.equal(meant(gave, said, 'recruiter').args.fact, 'results', said);
});

test('S6.AC-49 a person beside the job they may fit, and nothing twice', async () => {
  const c = await company(w.platform, signIn), job = await addJob(c.tenant, { title: 'Backend Developer', must_have_skills: ['Go', 'Redis'] });
  await addPerson(c.tenant, 'Vikram Sethi', { skills: ['Go'], years: 9, on: [[job.id, 'applied']] });
  const facts = (fact: string) => ({ tool: 'candidate_facts', args: { candidate: 'Vikram', fact } }), times = (text: string, re: RegExp) => text.match(re)?.length ?? 0;
  for (const answer of [{ ...facts('results'), also: [facts('background')] }, facts('background'), { ...facts('results'), also: [{ tool: 'job_facts', args: { job: 'Backend Developer', fact: 'skills' } }] }]) {
    const { text } = await ask(c.recruiter, 'does Vikram fit the backend developer job', answer);
    assert.equal(times(text, /9 years of experience/g), 1, text);
    assert.equal(times(text, /Backend Developer asks for Go and Redis/g), 1, text);
  }
  const none = await ask(c.recruiter, 'what does Vikram know', facts('background'));
  assert.doesNotMatch(none.text, /asks for/);
});

test('S6.AC-49 who shortlisted a person is in the history of that person', async () => {
  const gave = { tool: 'show_activity', args: { stage: 'shortlist' } }, history = (candidate: string) => ({ tool: 'candidate_facts', args: { candidate, fact: 'history' } });
  assert.deepEqual(meant(gave, 'who shortlisted Neha', 'recruiter'), history('Neha'));
  assert.deepEqual(meant(gave, 'Who rejected Neha Gupta?', 'recruiter'), history('Neha Gupta'));
  for (const said of ['who shortlisted people this week', 'who hired the most', 'who was shortlisted', 'who shortlisted candidates yesterday', 'who rejected someone today']) assert.equal(meant(gave, said, 'recruiter').tool, 'show_activity', said);
  assert.deepEqual(meant({ tool: 'none', args: {} }, 'who shortlisted Neha', 'recruiter'), history('Neha'));
  const c = await company(w.platform, signIn), job = await addJob(c.tenant, { title: 'Web Developer' }), p = await addPerson(c.tenant, 'Neha Sood', { on: [[job.id, 'applied']] });
  is(await c.admin.call('PATCH', `/applications/${p.apps[0]}`, { stage: 'shortlisted' }), 200);
  assert.match(JSON.stringify((await ask(c.recruiter, 'who shortlisted Neha', { ...gave, left_out: ['Neha'] })).items), /Asha Admin/);
});

test('S6.AC-53 the plain rules know when a teammate is free in a period', () => {
  assert.deepEqual(readPlainly('when is Nikhil free next week'), { tool: 'free_times', args: { person: 'Nikhil', day: 'next week' } });
  assert.deepEqual(readPlainly('when is Avery available tomorrow'), { tool: 'free_times', args: { person: 'Avery', day: 'tomorrow' } });
  assert.deepEqual(readPlainly('when is Nikhil free'), { tool: 'free_times', args: { person: 'Nikhil' } });
  assert.equal(readPlainly('when is Nikhil free for a call with Neha next week'), null);
});

test('S6.AC-58 who asks for questions by AI hears when AI does not write them here', async () => {
  const c = await company(w.platform, signIn), job = await addJob(c.tenant, { title: 'DevOps Engineer', must_have_skills: ['Kubernetes'], status: 'draft' }), round = await addRound(c.tenant, job.id, 'Technical');
  await withTenant(c.tenant, (tx) => tx.q(`UPDATE job_rounds SET kit_status = 'draft' WHERE id = $1`, [round.id]));
  const gave = { tool: 'add_questions', args: { job: 'DevOps Engineer', round: 'Technical' } };
  process.env.AI_JOBS = 'off';
  try {
    const r = await ask(c.recruiter, 'add AI questions to the technical round of the DevOps Engineer job', gave);
    assert.equal(r.status, 'needs_confirmation');
    assert.match(r.text, /^AI does not write questions here yet\. Add questions from the question bank/);
    assert.match((await ask(c.recruiter, 'add questions to the technical round of the DevOps Engineer job', gave)).text, /^Add questions from the question bank/);
  } finally { process.env.AI_JOBS = 'on'; }
});
