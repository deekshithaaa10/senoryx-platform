// Spec S6: everyday questions in Copilot, asked through the real app (AC-39, AC-41, AC-42, AC-44, AC-45, AC-47, AC-48, AC-51).
// The test plays the AI model and says which action and words it gives, so what is tried here is what the app does with them.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Client, approve, closeDb, is, newJob, signIn, start, withTenant } from './support.ts';
import { DAY, addInterview, addJob, addPerson, addReport, addRound, addTask, all, ask, at, chat, company, day, names, people, sent, writes } from './support-copilot.ts';

const { indexSweep } = await import('../services/intelligent/search-index.ts');
let w: Awaited<ReturnType<typeof start>>;
type Company = Awaited<ReturnType<typeof company>>;
after(closeDb);
const make = (interviewers?: string[]): Promise<Company> => company(w.platform, signIn, interviewers);
const longDay = (iso: string) => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

// ---- AC-39 and AC-51: people -------------------------------------------------------------------------------------------------

let seven: Company;
before(async () => {
  w = await start();
  seven = await make();
  const web = (await addJob(seven.tenant, { title: 'Web Developer' })).id, data = (await addJob(seven.tenant, { title: 'Data Analyst' })).id, add = (name: string, f: Parameters<typeof addPerson>[2]) => addPerson(seven.tenant, name, f);
  await add('Asha One', { skills: ['React'], city: 'Bengaluru', years: 6, on: [[web, 'applied']] });
  await add('Bilal Two', { skills: ['React'], city: 'Bengaluru, Karnataka', years: 5, on: [[web, 'screening']] });
  await add('Chitra Three', { skills: ['React'], city: 'Kochi', years: 7, on: [[web, 'interview']] });
  await add('Dinesh Four', { skills: ['SQL'], city: 'Pune', years: null, on: [[data, 'shortlisted']] });
  await add('Esha Five', { skills: ['SQL'], city: 'Navi Mumbai', years: 3, on: [[data, 'rejected']] });
  await add('Farid Six', { skills: ['Figma'], city: 'Mumbai', years: 4, about: 'Designs apps for a hospital group.', on: [[data, 'rejected']] });
  await add('Gita Seven', { skills: ['Figma'], city: 'Mumbai', years: 8, about: 'Designs screens for clinics.', on: [[web, 'rejected'], [data, 'interview']] });
  await indexSweep();
});
const find = (message: string, args: Record<string, unknown>, more = {}) => ask(seven.recruiter, message, { tool: 'find_candidates', args, ...more });

test('S6.AC-39 each condition is used exactly', async () => {
  const want: [string, Record<string, string>, string[]][] = [
    ['React developers in Bangalore', { query: 'React developers', city: 'Bangalore' }, ['Asha', 'Bilal']],
    ['candidates with more than 5 years experience', { years: 'more than 5 years' }, ['Asha', 'Chitra', 'Gita']],
    ['candidates with 5+ years', { years: '5+ years' }, ['Asha', 'Bilal', 'Chitra', 'Gita']],
    ['Who was rejected?', { stage: 'rejected' }, ['Esha', 'Farid', 'Gita']],
    ['Show candidates in interview stage', { stage: 'interview stage' }, ['Chitra', 'Gita']],
    ['Candidates who are not rejected', { stage: 'not rejected' }, ['Asha', 'Bilal', 'Chitra', 'Dinesh', 'Gita']],
    ['candidates in Mumbai', { city: 'Mumbai' }, ['Farid', 'Gita']],
    ['candidates in Pune or Mumbai', { city: 'Pune or Mumbai' }, ['Dinesh', 'Farid', 'Gita']],
    ['people who know React or SQL', { query: 'React or SQL' }, ['Asha', 'Bilal', 'Chitra', 'Dinesh', 'Esha']],
  ];
  const got: Record<string, any> = {};
  for (const [message, args, who] of want) {
    const r = got[message] = await find(message, args);
    assert.deepEqual(people(r), who, `${message}: ${r.text}`);
    assert.match(r.text, new RegExp(`\\b${who.length}\\b`), message);
    assert.doesNotMatch(r.text, /could not use/i, message);
  }
  assert.match(got['candidates with more than 5 years experience'].text, /1 .*no years/i);
  const gita = got['Who was rejected?'].items.find((x: any) => x.title.startsWith('Gita'));
  assert.match(gita.detail, /Web Developer/);
  assert.doesNotMatch(gita.detail, /Data Analyst/);

  const many = await find('How many candidates do we have?', {});
  assert.match(many.text, new RegExp(`\\b${is(await seven.recruiter.get('/overview'), 200).counts.candidates}\\b`));
  assert.match(many.text, /\b7\b/);

  const none = await find('React developers in Kochi with less than 3 years', { query: 'React developers', city: 'Kochi', years: 'less than 3 years' });
  assert.deepEqual(names(none), []);
  assert.match(none.text, /nobody/i);
  for (const word of [/React/, /Kochi/, /3 years/]) assert.match(none.text, word);
  assert.match(none.text, /without the years[^.]*\b1\b|\b1\b[^.]*without the years/i);
});

test('S6.AC-51 a word that the model left out is named, and so is a detail that nobody knows', async () => {
  for (const [message, args, word] of [['Show rejected candidates', {}, /rejected/i], ['React developers in Kochi', { query: 'React developers' }, /Kochi/], ['candidates with 5 years', {}, /5/]] as const) {
    const r = await find(message, args);
    assert.match(r.text, r.status === 'needs_details' ? word : new RegExp(`could not use[^.]*${word.source}`, 'i'), message);
  }
  const hands = await find('left handed React developers', { query: 'React developers' }, { left_out: ['left handed'] });
  assert.match(hands.text, /could not use[^.]*left handed/i);
  const chess = await find('React developers', { query: 'React developers', hobby: 'chess' });
  assert.match(chess.text, /could not use[^.]*chess/i);
});

test('S6.AC-51 who somebody is never counts', async () => {
  for (const [message, args] of [['female React developers', { query: 'React developers' }], ['young developers', { query: 'developers' }], ['candidates without kids', {}], ['Show me the women', {}]] as const) {
    const r = await find(message, args);
    assert.deepEqual(names(r), [], message);
    assert.match(r.text, /do not (?:choose|pick|sort)/i, message);
  }
  const forty = await find('candidates over 40', { years: 'over 40' });
  assert.deepEqual([forty.status, names(forty)], ['needs_details', []]);
  const care = await find('healthcare designers', { query: 'healthcare designers' });
  assert.match(care.text, /best match/i);
  assert.ok(names(care).length > 0);
  assert.doesNotMatch(care.text, /do not (?:choose|pick|sort)/i);
});

// ---- AC-41: results and people side by side ----------------------------------------------------------------------------------

test('S6.AC-41 results, contact details and a comparison', async () => {
  const { tenant, recruiter, ids } = await make(['Avery Panel']), who = ids['Avery Panel'];
  const job = (await addJob(tenant, { title: 'Web Developer', must_have_skills: ['React'] })).id, round = (await addRound(tenant, job, 'Panel')).id;
  const add = (name: string, f = {}) => addPerson(tenant, name, { skills: ['React'], city: 'Pune', years: 5, on: [[job, 'interview']], ...f });
  const [first, second, third, fourth] = [await add('Firoz Alpha', { phone: '+919811100001', years: 6 }), await add('Sana Beta', { phone: '+919811100002', city: 'Kochi' }), await add('Tariq Gamma'), await add('Usha Delta')];
  await add('Same Name'); await add('Same Name');
  const done = (p: any, days: number) => addInterview(tenant, p.apps[0], who, at(days, '11:00'), { status: 'completed', round });
  await addReport(tenant, (await done(first, -2)).id, 86, 'advance', 'Explains trade-offs well.', 'Little testing.');
  const planned = await addInterview(tenant, second.apps[0], who, at(3, '15:00'), { round });
  await done(third, -1);
  const card = await addReport(tenant, (await done(fourth, -3)).id, 70, 'advance');
  is(await recruiter.post(`/scorecards/${card.id}/decide`, { decision: 'decline' }), 200);

  const passed = (name: string) => ask(recruiter, `Did ${name} pass the interview?`, { tool: 'candidate_facts', args: { candidate: name, fact: 'results' } }).then(all);
  const one = await passed('Firoz');
  for (const part of [/\b86\b/, /Panel/, new RegExp(longDay(day(-2)).split(' ')[0]), /\b70\b/, /above/i, /Avery Panel recommend/i, /nobody has decided|not decided yet/i]) assert.match(one, part);
  const two = await passed('Sana');
  assert.match(two, /no result/i);
  assert.match(two, new RegExp(`\\b${Number(day(3).slice(8))}\\b`));
  assert.equal(planned.status, 'scheduled');
  assert.match(await passed('Tariq'), /feedback/i);
  const four = await passed('Usha');
  assert.match(four, /meets/i);
  assert.match(four, /Rhea Recruiter decided/i);
  assert.match(four, /not to move forward/i);
  assert.doesNotMatch(four, /Avery Panel recommend/i);

  const say = chat(recruiter), phone = (name: string) => ({ tool: 'candidate_facts', args: { candidate: name, fact: 'contact' } });
  assert.match(all(await say('Firoz phone number', phone('Firoz'))), new RegExp(is(await recruiter.get(`/candidates/${first.id}`), 200).phone_e164.replace('+', '\\+')));
  assert.match(all(await say('Usha phone number', phone('Usha'))), /no phone number is saved/i);
  const both = await say('compare Firoz and Sana', { tool: 'compare_candidates', args: { candidate: 'Firoz', other: 'Sana' } });
  assert.deepEqual(people(both), ['Firoz', 'Sana']);
  const [a, b] = both.items.map((x: any) => x.detail);
  for (const [detail, parts] of [[a, [/Web Developer/, /interview/i, /6 years/, /Pune/, /80%/, /86/]], [b, [/Web Developer/, /interview/i, /5 years/, /Kochi/, /80%/, /no (?:interview )?score/i]]] as const) for (const part of parts) assert.match(detail, part);
  assert.match(both.text, /decision is yours/i);
  const which = await say('compare Firoz and Same Name', { tool: 'compare_candidates', args: { candidate: 'Firoz', other: 'Same Name' } });
  assert.deepEqual([which.status, which.options.length], ['needs_details', 2]);

  sent.length = 0;
  await say('Show my tasks', { tool: 'list_tasks', args: { view: 'mine' } });
  const request = sent.find((s) => s.task === 'copilot')!.text;
  for (const secret of [first.phone_e164, first.email, second.phone_e164, '86']) assert.ok(!request.includes(secret), `${secret} was sent`);
});

// ---- AC-42: free times ---------------------------------------------------------------------------------------------------------

test('S6.AC-42 when interviewers are free', async () => {
  const { tenant, recruiter, panel, ids } = await make(['Farah Free', 'Omar Other', 'Nina None']), weekday = (days: number) => new Date(`${day(days)}T00:00:00Z`).getUTCDay();
  is(await panel[0].post('/availability', { days: [weekday(1)], start_time: '09:00', end_time: '13:00' }), 201);
  is(await panel[1].post('/availability', { days: [weekday(3)], start_time: '09:00', end_time: '13:00' }), 201);
  const job = (await addJob(tenant, { title: 'Web Developer' })).id, p = await addPerson(tenant, 'Busy Person', { on: [[job, 'interview']] });
  await addInterview(tenant, p.apps[0], ids['Farah Free'], at(1, '10:00'));
  const free = async (message: string, args: Record<string, string>) => { const r = await ask(recruiter, message, { tool: 'free_times', args }), t = all(r); assert.match(t, /other calendars/i, message); return t; };

  const farah = await free('Is Farah free tomorrow?', { person: 'Farah', day: 'tomorrow' });
  assert.match(farah, /9:00 am to 10:00 am/);
  assert.match(farah, /11:00 am to 1:00 pm/);
  assert.match(farah, new RegExp(longDay(day(1))));
  assert.match(await free('Is Omar free tomorrow?', { person: 'Omar', day: 'tomorrow' }), /not free/i);
  assert.match(await free('Is Nina free tomorrow?', { person: 'Nina', day: 'tomorrow' }), /no free times|not saved/i);
  const week = await free('When is Farah available?', { person: 'Farah' });
  assert.match(week, new RegExp(longDay(day(1))));
  assert.match(week, /next 7 days/i);
  const who = await free('Who can interview tomorrow?', { day: 'tomorrow' });
  assert.match(who, /Farah Free/);
  assert.match(who, /Nina None/);
  assert.doesNotMatch(who, /Omar Other[^"]*am to/);
  const long = await free('Is Farah free tomorrow for 90 minutes?', { person: 'Farah', day: 'tomorrow', minutes: '90 minutes' });
  assert.match(long, /11:00 am to 1:00 pm/);
  assert.doesNotMatch(long, /9:00 am to/);
});

// ---- AC-44: jobs and tasks by status --------------------------------------------------------------------------------------------

test('S6.AC-44 jobs and tasks by status, and how many applied', async () => {
  const { tenant, recruiter, admin, ids } = await make();
  const full = await addJob(tenant, { title: 'Senior Full-Stack Engineer', location: 'Mumbai' }), busy = await addJob(tenant, { title: 'Data Analyst', location: 'Pune' }), quiet = await addJob(tenant, { title: 'Writer', location: 'Pune' });
  await addJob(tenant, { title: 'Old Role', status: 'closed' }); await addJob(tenant, { title: 'New Idea', status: 'draft' });
  await addPerson(tenant, 'Lena Full', { on: [[full.id, 'screening']] });
  for (const [i, stage] of ['applied', 'screening', 'interview', 'rejected'].entries()) await addPerson(tenant, `Applicant Number${i}`, { on: [[busy.id, stage]] });
  await addTask(tenant, 'Call the bank', new Date(Date.now() - DAY), ids['Asha Admin']);
  await addTask(tenant, 'Plan the offsite', new Date(Date.now() + 8 * DAY));

  const jobs = (message: string, args: Record<string, string>) => ask(recruiter, message, { tool: 'list_jobs', args });
  const open = await jobs('How many open jobs?', { status: 'open' });
  assert.match(open.text, new RegExp(`\\b${is(await recruiter.get('/overview'), 200).counts.open_jobs}\\b`));
  assert.deepEqual(names(open).sort(), ['Data Analyst', 'Senior Full-Stack Engineer', 'Writer']);
  assert.deepEqual(names(await jobs('Show closed jobs', { status: 'closed' })), ['Old Role']);
  assert.deepEqual(names(await jobs('Which jobs are in Mumbai?', { city: 'Mumbai' })), ['Senior Full-Stack Engineer']);
  assert.deepEqual(names(await jobs('Which jobs have no applicants?', { status: 'no applicants' })).filter((n) => n !== 'New Idea' && n !== 'Old Role'), [quiet.title]);

  const best = await ask(recruiter, 'Who is the best candidate for the full stack job?', { tool: 'top_candidates', args: { job: 'full stack' } });
  assert.deepEqual(names(best), ['Lena Full']);
  assert.match(best.text, /Senior Full-Stack Engineer/);
  assert.match(best.text, /skills/i);
  assert.match(best.text, /1 .*no interview score/i);
  const applied = all(await ask(recruiter, 'How many people applied for Data Analyst?', { tool: 'job_facts', args: { job: 'Data Analyst', fact: 'applied' } }));
  assert.match(applied, /\b4\b/);
  assert.match(applied, /\b3\b[^.]*in progress/i);

  const tasks = (message: string, args: Record<string, string>) => ask(recruiter, message, { tool: 'list_tasks', args });
  assert.deepEqual(names(await tasks('Which tasks are overdue?', { due: 'overdue' })), ['Call the bank']);
  assert.deepEqual(names(await tasks('Which tasks does Asha have?', { person: 'Asha' })), ['Call the bank']);
  assert.ok(admin);
});

// ---- AC-45: small talk and what cannot be told ----------------------------------------------------------------------------------------

test('S6.AC-45 every message gets an answer', async () => {
  const expert = await signIn('alex@experts.example'), say = chat(w.jordan);
  const job = await newJob(w.jordan, { title: 'Greeting Tester' }), round = is(await w.jordan.get(`/jobs/${job.id}`), 200).rounds[0];
  await approve(w.jordan, round.id);
  is(await w.jordan.post('/candidates', { full_name: 'Zubin Waits', email: 'zubin@mail.example', job_id: job.id }), 201);
  const booking = await say(`Schedule an interview with Zubin and Avery on ${longDay(day(40))} at 11am`, { tool: 'schedule_interview', args: { candidate: 'Zubin', interviewer: 'Avery', day: longDay(day(40)), time: '11am' } });
  assert.equal(booking.status, 'needs_confirmation', booking.text);

  const small = (kind: string) => ({ tool: 'small_talk', args: { kind } });
  for (const [message, answer] of [['hi', small('greeting')], ['hello, good morning', small('greeting')]] as const) assert.match((await ask(w.jordan, message, answer)).text, /Jordan/);
  assert.match((await ask(expert, 'hello', small('greeting'))).text, /Alex/);
  const texts: string[] = [];
  for (const [message, answer] of [['thank you', small('thanks')], ['who are you', small('who')], ['what is senoryx', small('website')]] as const) texts.push((await ask(w.jordan, message, answer)).text);
  assert.match(texts[1], /Copilot/);
  assert.match(texts[2], /hiring|interview/i);
  for (const t of texts) assert.doesNotMatch(t, /did not understand/i);
  assert.equal(new Set(texts).size, 3);

  assert.equal((await ask(w.jordan, 'Hi, show my tasks', { tool: 'list_tasks', args: { view: 'mine' } })).tool, 'list_tasks');
  const pay = await ask(w.jordan, 'What salary does Zubin want?', { tool: 'candidate_facts', args: { candidate: 'Zubin', fact: 'wanted_salary' } });
  assert.match(pay.text, /The app has no field for that\./);
  assert.match(all(pay), /Zubin Waits/);
  assert.match(all(pay), /Greeting Tester/);
  const rain = await ask(w.jordan, 'What is the weather in Pune?', { tool: 'none', about: 'other_topic' });
  assert.equal(rain.tool, 'none');
  assert.match(rain.text, /only help with this website/i);
  assert.doesNotMatch(rain.text, /did not understand/i);
  const odd = await ask(w.jordan, 'asdf qwer', { tool: 'none', about: 'unclear' });
  assert.match(odd.text, /did not understand/i);
  assert.ok(odd.options.length >= 1 && odd.options.length <= 3);
  assert.match((await ask(w.jordan, 'Can we sponsor a visa for Zubin?', { tool: 'none', about: 'hiring' })).text, /I cannot look that up yet\./);

  const thanks = await say('thanks', small('thanks'));
  assert.match(thanks.text, /still waits/i);
  assert.doesNotMatch(thanks.text, /did not understand/i);
  const yes = await say('yes');
  assert.deepEqual([yes.status, yes.tool], ['succeeded', 'schedule_interview'], yes.text);
});

// ---- AC-47: typing mistakes --------------------------------------------------------------------------------------------------------------

test('S6.AC-47 a name with a typing mistake is offered, never taken', async () => {
  const { tenant, recruiter, panel, ids } = await make(['Wendy Week']), job = (await addJob(tenant, { title: 'Web Developer' })).id;
  await addPerson(tenant, 'Rohan Verma', { about: 'Secret detail one.', on: [[job, 'interview']] });
  const maya = await addPerson(tenant, 'Maya Chen', { on: [[job, 'interview']] });
  await addInterview(tenant, maya.apps[0], ids['Wendy Week'], at(2, '10:00'));
  const rohna = await ask(recruiter, 'Tell me about Rohna', { tool: 'candidate_summary', args: { candidate: 'Rohna' } });
  assert.deepEqual([rohna.status, rohna.options.map((o: any) => /Rohan Verma/.test(o.label))], ['needs_details', [true]]);
  assert.doesNotMatch(all(rohna), /Secret detail|Web Developer/);
  const say = chat(recruiter), mya = await say("When is Mya's interview?", { tool: 'interview_facts', args: { candidate: "Mya's", fact: 'when' } });
  assert.equal(mya.status, 'needs_details');
  assert.ok(mya.options.some((o: any) => /Maya Chen/.test(o.label)), all(mya));
  assert.match(all(await say(mya.options[0].label)), /10:00/);
  const gone = await ask(recruiter, 'Tell me about Zebediah', { tool: 'candidate_summary', args: { candidate: 'Zebediah' } });
  assert.match(gone.text, /could not find/i);
  assert.ok(!gone.options?.length);

  const free = (message: string, days: string) => ask(panel[0], message, { tool: 'add_availability', args: { days, start: '10am', end: '1pm' } });
  const saved = async () => (is(await panel[0].get('/availability'), 200) as any[]).map((x) => x.day_of_week);
  const weekly = await free('I am free weekly 10am to 1pm', 'weekly');
  assert.deepEqual([weekly.status, await saved()], ['needs_details', []]);
  assert.match((await free('I am free on wednsday 10am to 1pm', 'wednsday')).text, /Wednesday/);
  assert.deepEqual(await saved(), [3]);
});

// ---- AC-48: follow-ups ---------------------------------------------------------------------------------------------------------------------

test('S6.AC-48 a follow-up keeps the rest of the question', async () => {
  const { tenant, recruiter, ids } = await make(['Ravi Panel']), who = ids['Ravi Panel'], job = (await addJob(tenant, { title: 'Data Analyst' })).id, round = (await addRound(tenant, job, 'Panel')).id;
  const add = (name: string, years: number, city: string) => addPerson(tenant, name, { years, city, skills: ['SQL'], on: [[job, 'interview']] });
  const anika = await add('Anika Shah', 4, 'Pune'), rohan = await add('Rohan Verma', 5, 'Pune');
  await add('Sameer Joshi', 2, 'Pune'); await add('Kabir Mehta', 9, 'Delhi');
  const sinceMonday = (new Date(`${day(0)}T00:00:00Z`).getUTCDay() + 6) % 7;
  await addInterview(tenant, anika.apps[0], who, at(-sinceMonday, '09:00'), { status: 'completed', round }).then((i) => addReport(tenant, i.id, 81, 'advance'));
  await addInterview(tenant, rohan.apps[0], who, at(-sinceMonday, '12:00'), { status: 'completed', round }).then((i) => addReport(tenant, i.id, 44, 'decline'));
  await addInterview(tenant, anika.apps[0], who, at(9 - sinceMonday, '10:00'), { round });

  let say = chat(recruiter);
  const first = await say('Show interviews this week', { tool: 'list_interviews', args: { day: 'this week' } });
  assert.equal(first.items.length, 2);
  const next = await say('and next week?', { tool: 'list_interviews', args: { day: 'next week' }, continues: true });
  assert.equal(next.items.length, 1, next.text);
  assert.match(next.text, new RegExp(longDay(day(7 - sinceMonday))));

  say = chat(recruiter);
  assert.deepEqual(people(await say('Candidates in Pune', { tool: 'find_candidates', args: { city: 'Pune' } })), ['Anika', 'Rohan', 'Sameer']);
  const more = await say('how many of them have more than 3 years?', { tool: 'find_candidates', args: { years: 'more than 3 years' }, continues: true });
  assert.match(more.text, /\b2\b/);
  assert.match(more.text, /Pune/);
  assert.match(more.text, /3 years/);

  say = chat(recruiter);
  assert.match(all(await say('Did Anika pass the interview?', { tool: 'candidate_facts', args: { candidate: 'Anika', fact: 'results' } })), /\b81\b/);
  const his = all(await say('what about Rohan?', { tool: 'candidate_facts', args: { candidate: 'Rohan' }, continues: true }));
  assert.match(his, /Rohan Verma/);
  assert.match(his, /\b44\b/);

  process.env.AI_COPILOT_TEXT = 'on';
  try {
    say = chat(recruiter);
    writes((n) => (n === 1 ? 'A long first text about Python work.' : 'A short text.'));
    const draft = { tool: 'write_text', args: { kind: 'job_description' } };
    assert.match((await say('Write a job description for a python developer', draft)).text, /A long first text/);
    sent.length = 0;
    assert.match((await say('make it shorter', { tool: 'write_text', continues: true })).text, /A short text\./);
    const asked = sent.find((s) => s.task === 'copilot_text')!.text;
    assert.match(asked, /A long first text about Python work\./);
    assert.match(asked, /make it shorter/);
  } finally { writes(); delete process.env.AI_COPILOT_TEXT; }

  const alone = await ask(recruiter, 'and next week?', { tool: 'list_interviews', args: { day: 'next week' }, continues: true });
  assert.notEqual(alone.status, 'succeeded');
  assert.match(alone.text, /\?/);
  assert.deepEqual(names(alone), []);
});

// ---- AC-9 and AC-13: who may ask, and what is counted -----------------------------------------------------------------------------------------

test('S6.AC-9 look-ups for recruiters are refused to those who interview, and facts about the company to recruiters', async () => {
  const { tenant, recruiter, panel, ids } = await make(['Pia Panel']), expert = await signIn('alex@experts.example');
  const args: Record<string, Record<string, string>> = {
    candidate_facts: { candidate: 'Maya', fact: 'results' }, job_facts: { job: 'Data Analyst', fact: 'pay' }, compare_candidates: { candidate: 'Maya', other: 'Rohan' }, team_facts: { fact: 'members' }, free_times: { person: 'Avery' }, show_activity: { day: 'yesterday' }, hiring_delays: {},
  };
  for (const who of [panel[0], expert]) for (const [tool, a] of Object.entries(args)) assert.equal((await ask(who, `Please do ${tool}`, { tool, args: a }, 403)).error.code, 'INC_AI_003', tool);
  assert.equal((await ask(recruiter, 'How much did we spend on AI?', { tool: 'company_facts', args: { fact: 'spending' } }, 403)).error.code, 'INC_AI_003');
  const kept = await withTenant(tenant, (tx) => tx.q(`SELECT tool_called AS tool FROM copilot_actions WHERE user_id = $1 AND execution_status = 'rejected_rbac' ORDER BY created_at`, [ids['Pia Panel']]));
  assert.deepEqual(kept.map((k) => k.tool), Object.keys(args));
});

test('S6.AC-13 an interview whose time has passed is not one to come', async () => {
  const { tenant, recruiter, ids } = await make(['Pia Panel']), job = (await addJob(tenant, { title: 'Data Analyst' })).id, p = await addPerson(tenant, 'Omkar Shah', { on: [[job, 'interview']] });
  await addInterview(tenant, p.apps[0], ids['Pia Panel'], at(-1, '10:00')); await addInterview(tenant, p.apps[0], ids['Pia Panel'], at(2, '10:00'));
  const both = await ask(recruiter, 'Check pending tasks and interviews', { tool: 'list_tasks', args: { view: 'open' }, also: [{ tool: 'list_interviews', args: { view: 'upcoming' } }] });
  assert.match(both.text, /1 upcoming interview\b/);
  const how = await ask(recruiter, 'Check recruitment progress', { tool: 'recruitment_progress' });
  assert.match(how.text, /1 (?:of them )?[^.]*past (?:its|their) time/i);
  assert.match(how.text, /last 7 days/i);
});
