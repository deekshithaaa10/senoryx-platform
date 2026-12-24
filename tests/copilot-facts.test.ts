// Spec S6: facts that Copilot tells (AC-49, AC-50). Every answer is compared with what the app's own address returns at that
// moment. The test plays the AI model, which only gives the id of the fact.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { type Client, closeDb, is, signIn, start, withTenant } from './support.ts';
import { addInterview, addJob, addPerson, addReport, addRound, all, ask, at, company, day } from './support-copilot.ts';

let w: Awaited<ReturnType<typeof start>>, c: Awaited<ReturnType<typeof company>>, job: any, person: any, planned: any;
before(async () => {
  w = await start();
  c = await company(w.platform, signIn, ['Ira Panel', 'Dev Bench']);
  const run = (sql: string, p: unknown[]) => withTenant(c.tenant, (tx) => tx.q(sql, p)), ira = c.ids['Ira Panel'];
  job = await addJob(c.tenant, { title: 'Payments Engineer', department: 'Money', location: 'Pune', work_mode: 'hybrid', urgency: 'urgent', must_have_skills: ['React', 'Kafka'], experience_min_yrs: 4, experience_max_yrs: 8, ctc_min_inr: 2400000, ctc_max_inr: 3600000, positions_target: 3, target_fill_date: '2027-03-15' });
  const first = await addRound(c.tenant, job.id, 'Screening call'), second = await addRound(c.tenant, job.id, 'Deep dive', 70, 2);
  await run(`INSERT INTO job_round_questions (tenant_id, job_id, round_id, question_order, question_type, source_origin, question_text, sample_answer, review_status) VALUES ($1,$2,$3,1,'technical','manual','How do you order events in Kafka?','By key.','accepted')`, [c.tenant, job.id, second.id]);
  await addPerson(c.tenant, 'Hira Joined', { on: [[job.id, 'hired']] });
  person = await addPerson(c.tenant, 'Lakshmi Pillai', { phone: '+919811122233', city: 'Kochi', years: 7, about: 'Worked on settlement systems.', skills: ['Kafka', 'React'], on: [[job.id, 'interview']] });
  await run(`UPDATE applications SET source = 'csv_import', created_at = $2 WHERE id = $1`, [person.apps[0], at(-6, '10:00')]);
  await run(`INSERT INTO candidate_documents (tenant_id, candidate_id, file_name, s3_bucket, s3_key, mime_type, file_size_bytes, is_primary) VALUES ($1,$2,'lakshmi-cv.pdf','local','x/cv.pdf','application/pdf',10,TRUE)`, [c.tenant, person.id]);
  await run(`INSERT INTO consent_records (tenant_id, subject_type, subject_id, consent_type, policy_version, granted) VALUES ($1,'candidate',$2,'data_processing_dpdp','v1',TRUE)`, [c.tenant, person.id]);
  const done = await addInterview(c.tenant, person.apps[0], ira, at(-2, '11:00'), { status: 'completed', round: first.id });
  await addReport(c.tenant, done.id, 77, 'advance', 'Knows event ordering very well.', 'Little work with large teams.');
  planned = await addInterview(c.tenant, person.apps[0], ira, at(3, '15:00'), { round: second.id });
  await run(`INSERT INTO interview_assignments (tenant_id, interview_id, interviewer_user_id, status) VALUES ($1,$2,$3,'pending')`, [c.tenant, planned.id, ira]);
  await run(`INSERT INTO interview_reschedule_logs (tenant_id, interview_id, requested_by_role, old_start_at, new_start_at, reason) VALUES ($1,$2,'candidate',$3,$4,'Travelling that day')`, [c.tenant, planned.id, at(2, '15:00'), at(3, '15:00')]);
  await run(`INSERT INTO notification_deliveries (tenant_id, trigger_event, channel, provider, recipient_address, entity_type, entity_id, idempotency_key, subject, status, error_detail) VALUES ($1,'candidate_invite','email','aws_ses',$2,'interview',$3,'facts-invite','Your interview','bounced','No such mailbox')`, [c.tenant, person.email, planned.id]);
  is(await c.panel[0].post('/availability', { days: [2], start_time: '14:00', end_time: '17:00' }), 201);
  is(await c.recruiter.put(`/candidates/${person.id}/whatsapp`, { agreed: true }), 200);
  is(await c.recruiter.post('/candidates/import-csv', { file_name: 'people.csv', text: 'name,email\nCsv Person,csv.person@mail.example\n' }), 201);
  is(await c.admin.post('/memberships', { full_name: 'Uma Waiting', email: `uma@${c.domain}`, role: 'recruiter' }), 201);
  // Moved by hand, so that the history holds a hire of this month.
  const joins = await addPerson(c.tenant, 'Nadia Hired', { on: [[(await addJob(c.tenant, { title: 'Writer' })).id, 'offer']] });
  is(await c.recruiter.patch(`/applications/${joins.apps[0]}`, { stage: 'hired' }), 200);
});
after(closeDb);

const fact = (who: Client, tool: string, args: Record<string, string>, status = 200) => ask(who, `Tell me: ${Object.values(args).join(' ')}`, { tool, args }, status);
/** "14:00:00" as the website writes it: "2:00 pm". */
const clock = (t: string) => `${(Number(t.slice(0, 2)) + 11) % 12 + 1}${t.slice(2, 5)} ${Number(t.slice(0, 2)) < 12 ? 'am' : 'pm'}`;
const month = (iso: string) => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(iso));
const holds = (r: any, parts: (string | RegExp)[], what: string) => { const t = all(r); for (const p of parts) assert.ok(typeof p === 'string' ? t.includes(p) : p.test(t), `${what}: ${p} is not in ${t}`); };

test('S6.AC-49 facts about a person', async () => {
  const p = is(await c.recruiter.get(`/candidates/${person.id}`), 200), app = p.applications[0];
  const want: Record<string, (string | RegExp)[]> = {
    results: ['77', 'Screening call'], feedback: ['Knows event ordering very well.', 'Little work with large teams.'], contact: [p.phone_e164, p.email], jobs: ['Payments Engineer', /interview/i],
    applied: [month(app.created_at), /CSV/i], resume: ['lakshmi-cv.pdf'], consent: [/personal data/i, month(p.consents[0].recorded_at)], invitation: [/bounced/i], whatsapp: [/agreed/i, 'Rhea Recruiter'],
    background: ['Kafka', '7 years', 'Kochi'], history: [/WhatsApp/],
  };
  for (const [id, parts] of Object.entries(want)) holds(await fact(c.recruiter, 'candidate_facts', { candidate: 'Lakshmi', fact: id }), ['Lakshmi Pillai', ...parts], `candidate_facts ${id}`);
  // Nothing saved is said as nothing saved.
  for (const id of ['resume', 'consent', 'contact', 'whatsapp', 'invitation', 'feedback', 'background']) holds(await fact(c.recruiter, 'candidate_facts', { candidate: 'Hira', fact: id }), ['Hira Joined', /\bno\b|nothing|not saved|has not/i], `nothing for ${id}`);
});

test('S6.AC-49 facts about a job', async () => {
  const j = (is(await c.recruiter.get('/jobs'), 200) as any[]).find((x) => x.id === job.id);
  const want: Record<string, (string | RegExp)[]> = {
    status: [/open/i], rounds: ['Screening call', 'Deep dive', /\b2\b/], questions: [new RegExp(`\\b${j.questions}\\b`)], skills: ['React', 'Kafka'], years: [/4 to 8 years/], pay: [/24,00,000/, /36,00,000/],
    positions: [/\b3\b/, /\b2\b[^.]*(?:left|open)/i], target_date: [/15 March 2027/], place: ['Pune', /hybrid/i], urgent: [/urgent/i], applied: [/\b2\b/], history: [/nothing|no /i],
  };
  for (const [id, parts] of Object.entries(want)) holds(await fact(c.recruiter, 'job_facts', { job: 'Payments Engineer', fact: id }), ['Payments Engineer', ...parts], `job_facts ${id}`);
  holds(await fact(c.recruiter, 'job_facts', { job: 'Writer', fact: 'pay' }), [/no pay range is saved/i], 'no pay range');
});

test('S6.AC-49 facts about an interview, the team and oneself', async () => {
  const iv: Record<string, (string | RegExp)[]> = {
    when: [/3:00 pm/], who: ['Ira Panel'], answer: [/not answered|has not accepted|no answer/i], invitation: [/bounced/i], new_time: [/candidate/i, 'Travelling that day'], background: ['Kafka', '7 years'], questions: ['How do you order events in Kafka?'],
  };
  for (const [id, parts] of Object.entries(iv)) holds(await fact(c.recruiter, 'interview_facts', { candidate: 'Lakshmi', fact: id }), ['Lakshmi Pillai', ...parts], `interview_facts ${id}`);

  const team: [Record<string, string>, (string | RegExp)[]][] = [
    [{ fact: 'members' }, ['Ira Panel', 'Dev Bench', 'Asha Admin', 'Rhea Recruiter', /interviewer/i]], [{ fact: 'role', person: 'Dev' }, ['Dev Bench', /interviewer/i]], [{ fact: 'email', person: 'Dev' }, [`panel1@${c.domain}`]],
    [{ fact: 'invitations' }, ['Uma Waiting']], [{ fact: 'interviews_held', person: 'Ira' }, ['Ira Panel', /\b1\b/]], [{ fact: 'average_score', person: 'Ira' }, [/\b77\b/]], [{ fact: 'feedback_time', person: 'Ira' }, [/\b2(?:\.0)? hours/]]];
  for (const [args, parts] of team) holds(await fact(c.recruiter, 'team_facts', args), parts, `team_facts ${args.fact}`);

  const mine: Record<string, (string | RegExp)[]> = { me: ['Rhea Recruiter', /recruiter/i, `rhea@${c.domain}`], free_times: [/no free times/i], import: ['1', /added|created/i] };
  for (const [id, parts] of Object.entries(mine)) holds(await fact(c.recruiter, 'my_facts', { fact: id }), parts, `my_facts ${id}`);
});

test('S6.AC-49 facts about the company are for its org admins', async () => {
  const bill = is(await c.admin.get('/billing'), 200), keep = is(await c.admin.get('/tenant-settings'), 200), spent = is(await c.admin.get(`/reports/usage?from=${day(0).slice(0, 8)}01&to=${day(0)}`), 200);
  const want: Record<string, (string | RegExp)[]> = {
    spending: [new RegExp(`₹${spent.total_inr.replace('.', '\\.')}|₹${Number(spent.total_inr).toFixed(0)}`)], plan: [bill.subscription?.name ?? /no plan/i],
    interviews_left: [new RegExp(`\\b${bill.usage.used}\\b`), new RegExp(`\\b${bill.usage.monthly_quota - bill.usage.used}\\b`)], retention: [new RegExp(`\\b${keep.retention_days} days`)],
  };
  for (const [id, parts] of Object.entries(want)) {
    // Asking costs a little itself, so spending is compared by its rupees.
    if (id === 'spending') holds(await fact(c.admin, 'company_facts', { fact: id }), [/₹\d/, /this month/i], id); else holds(await fact(c.admin, 'company_facts', { fact: id }), parts, id);
    const no = await fact(c.recruiter, 'company_facts', { fact: id }, 403);
    assert.equal(no.error.code, 'INC_AI_003');
  }
});

test('S6.AC-49 a fact that is not in the list, and the hires of this month', async () => {
  for (const [tool, args] of [['candidate_facts', { candidate: 'Lakshmi', fact: 'shoe_size' }], ['job_facts', { job: 'Payments Engineer', fact: 'mood' }], ['team_facts', { fact: 'birthdays' }]] as const) {
    const r = await fact(c.recruiter, tool, args);
    assert.match(r.text, /I cannot look that up yet\./, tool);
    assert.ok(r.link, tool);
  }
  const hired = await ask(c.recruiter, 'Who was hired this month?', { tool: 'show_activity', args: { day: 'this month', stage: 'hired' } }), t = all(hired);
  assert.match(t, /Nadia Hired/);
  assert.doesNotMatch(t, /Hira Joined|Lakshmi/);
  assert.match(t, new RegExp(month(new Date().toISOString())));
});

// ---- AC-50 --------------------------------------------------------------------------------------------------------------------------

test('S6.AC-50 an interviewer and an expert get facts about their own work only', async () => {
  const north = w.north, avery = w.avery, alex = await signIn('alex@experts.example');
  await withTenant(north, (tx) => tx.q(`UPDATE interviews SET status = 'cancelled'`));
  const vacancy = await addJob(north, { title: 'Release Manager' }), round = await addRound(north, vacancy.id, 'Panel');
  await withTenant(north, (tx) => tx.q(`INSERT INTO job_round_questions (tenant_id, job_id, round_id, question_order, question_type, source_origin, question_text, sample_answer, review_status) VALUES ($1,$2,$3,1,'technical','manual','How do you plan a release?','With a checklist.','accepted')`, [north, vacancy.id, round.id]));
  for (const [who, email, own, others] of [[avery, w.ids.Avery, 'Meera Mine', 'Yash Yours'], [alex, w.ids.Alex, 'Yash Yours', 'Meera Mine']] as const) {
    const p = await addPerson(north, own, { phone: null, years: own.startsWith('M') ? 6 : 9, about: `Background of ${own}.`, skills: ['Docker'], on: [[vacancy.id, 'interview']] });
    await addInterview(north, p.apps[0], email, at(own.startsWith('M') ? 4 : 5, '11:00'), { round: round.id });
    const old = await addInterview(north, p.apps[0], email, at(-4, '11:00'), { status: 'completed', round: round.id });
    await addReport(north, old.id, own.startsWith('M') ? 61 : 92, 'hold', `Feedback about ${own}.`);
    const free = is(await who.get('/availability'), 200)[0] as any;
    const mine = async (message: string, tool: string, args: Record<string, string>) => { const r = await ask(who, message, { tool, args }), t = all(r); assert.ok(!t.includes(others), t); return t; };
    const about = await mine('Tell me about my candidate', 'interview_facts', { fact: 'background' });
    assert.ok(about.includes(own) && about.includes(`Background of ${own}.`), about);
    assert.match(await mine('What questions should I ask?', 'interview_facts', { fact: 'questions' }), /How do you plan a release\?/);
    const times = await mine('When am I free?', 'my_facts', { fact: 'free_times' });
    assert.ok(times.includes(clock(free.start_time)) && times.includes(clock(free.end_time)), times);
    const said = await mine('What feedback did I give?', 'interview_facts', { fact: 'my_feedback' });
    assert.ok(said.includes(`Feedback about ${own}.`), said);
    for (const [tool, args] of [['candidate_facts', { candidate: own, fact: 'contact' }], ['interview_facts', { candidate: own, fact: 'contact' }]] as const) {
      const no = await ask(who, `What is the phone number of ${own}?`, { tool, args }, 403);
      assert.equal(no.error.code, 'INC_AI_003');
      assert.match(no.error.message, /recruiters and org(?:anization)? admins have/i);
      assert.ok(!JSON.stringify(no).includes('@mail.example'));
    }
  }
  const pay = is(await alex.get('/experts/me/payouts'), 200), money = (n: number) => new Intl.NumberFormat('en-IN').format(n);
  const earned = all(await ask(alex, 'How much have I earned?', { tool: 'my_facts', args: { fact: 'payments' } }));
  assert.ok(earned.includes(money(pay.totals.paid)) && earned.includes(money(pay.totals.processing)), earned);
  assert.equal(is(await alex.get('/experts/me'), 200).approval_status, 'approved');
  assert.match(all(await ask(alex, 'Am I approved?', { tool: 'my_facts', args: { fact: 'approval' } })), /you are approved/i);
});
