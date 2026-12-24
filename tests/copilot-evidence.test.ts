// Spec S6: what was said and noted in an interview, and how the company is set up, asked in Copilot (AC-59, AC-61). The test
// plays the AI model and says which action and words it gives.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { closeDb, is, signIn, start, withTenant } from './support.ts';
import { addInterview, addJob, addPerson, addReport, addRound, all, ask, at, company, names, sent } from './support-copilot.ts';

const { readPlainly } = await import('../services/intelligent/plain-reading.ts');
let w: Awaited<ReturnType<typeof start>>;
after(closeDb);
before(async () => { w = await start(); });

// ---- AC-59: evidence from an interview --------------------------------------------------------------------------------------------

test('S6.AC-59 ratings, bookmarks and the transcript are shown word for word', async () => {
  const c = await company(w.platform, signIn, ['Ira Panel', 'Omar Panel']), job = await addJob(c.tenant, { title: 'Web Developer' }), round = (await addRound(c.tenant, job.id, 'Panel')).id;
  const interviewed = async (name: string) => { const p = await addPerson(c.tenant, name, { on: [[job.id, 'interview']] }); return addInterview(c.tenant, p.apps[0], c.ids['Ira Panel'], at(-1, '11:00'), { status: 'completed', round }); };
  const maya = await interviewed('Maya Sen'), anika = await interviewed('Anika Roy'), rohan = await interviewed('Rohan Das');
  const report = await addReport(c.tenant, maya.id, 78, 'advance');
  await addReport(c.tenant, anika.id, 66, 'hold');
  const lines = ['Tell me about your last project.', 'I built a booking page in React.', 'Did you do any testing there?', 'Yes, I was testing every form with Playwright.', 'What was hard?', 'Slow pages. I moved the lists to the server.', 'How did you know it worked?',
    'The tests got faster and people stayed longer.', 'Anything you would change?', 'I would start with fewer libraries.', 'Do you have a question for me?', 'What does the team look like?'];
  const write = (id: string, who: string) => withTenant(c.tenant, async (tx) => {
    for (const [i, text] of lines.entries()) await tx.q(`INSERT INTO interview_transcript_segments (tenant_id, interview_id, sequence_no, speaker_role, speaker_name, start_ms, end_ms, transcript_text) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [c.tenant, id, i + 1, i % 2 ? 'candidate' : 'interviewer', i % 2 ? who : 'Ira Panel', i * 60_000, i * 60_000 + 20_000, text]);
  });
  await write(maya.id, 'Maya Sen'); await write(rohan.id, 'Rohan Das');
  await withTenant(c.tenant, async (tx) => {
    for (const [ms, note] of [[180_000, 'Good answer on Playwright'], [300_000, 'Come back to slow pages']] as const) await tx.q('INSERT INTO interview_bookmarks (tenant_id, interview_id, timestamp_ms, note) VALUES ($1,$2,$3,$4)', [c.tenant, maya.id, ms, note]);
    for (const [name, category, n, note] of [['Communication', 'communication', 84, 'Short and clear answers.'], ['Technical skill', 'technical', 72, null]] as const) await tx.q('INSERT INTO scorecard_criteria_ratings (tenant_id, scorecard_id, criterion_name, category, rating_score, evidence_note) VALUES ($1,$2,$3,$4,$5,$6)', [c.tenant, report.id, name, category, n, note]);
  });
  sent.length = 0;
  const about = (message: string, candidate: string, fact: string, more = {}, who = c.recruiter) => ask(who, message, { tool: 'candidate_facts', args: { candidate, fact, ...more } });

  const rated = await about('How was Maya rated on communication?', 'Maya', 'ratings');
  assert.match(all(rated), /Communication/);
  assert.match(all(rated), /\b84\b/);
  assert.match(all(rated), /Short and clear answers\./);
  assert.doesNotMatch(all(rated), /\b72\b/);
  assert.match(all(await about("Show Maya's skill ratings", 'Maya', 'ratings')), /\b84\b.*\b72\b/s);

  const testing = await about('What did Maya say about testing?', 'Maya', 'transcript', { words: 'testing' });
  assert.deepEqual(names(testing), [lines[3], lines[7]]);
  assert.match(testing.text, /\b2\b/);
  assert.match(testing.items[0].detail, /Maya Sen.*minute 3/);
  assert.equal(testing.link, `/reports/${report.id}`);
  // The rules read the words themselves when the model leaves them out, and an unnamed speaker is anybody.
  assert.deepEqual(names(await about('What did Maya say about testing?', 'Maya', 'transcript')), [lines[3], lines[7]]);
  assert.deepEqual(names(await about("Where was testing mentioned in Maya's interview?", 'Maya', 'transcript', { words: 'testing' })), [lines[2], lines[3], lines[7]]);
  assert.deepEqual(names(await about('What did the interviewer say to Maya about testing?', 'Maya', 'transcript', { words: 'testing' })), [lines[2]]);

  const sailing = await about('What did Maya say about sailing?', 'Maya', 'transcript', { words: 'sailing' });
  assert.deepEqual(names(sailing), []);
  assert.match(sailing.text, /"sailing"/);
  assert.match(sailing.text, /not (?:occur|come up|said)|does not/i);

  assert.deepEqual(names(await about("Show the bookmarks from Maya's interview", 'Maya', 'bookmarks')), ['Good answer on Playwright', 'Come back to slow pages']);
  assert.match((await about("Show me Anika's transcript", 'Anika', 'transcript')).text, /no transcript is saved/i);
  assert.match((await about("Show me Rohan's transcript", 'Rohan', 'transcript')).text, /I can show this once feedback for the interview is given\./);
  assert.match((await about("Show Rohan's ratings", 'Rohan', 'ratings')).text, /I can show this once feedback for the interview is given\./);

  const sum = await about("Summarise Maya's transcript", 'Maya', 'transcript');
  assert.match(sum.text, /\b12 lines\b/);
  assert.match(sum.text, /do not (?:sum up|summari[sz]e)/i);
  assert.equal(sum.link, `/reports/${report.id}`);
  for (const line of lines) assert.ok(!all(sum).includes(line), line);

  const found = await about('How did Maya find the interview?', 'Maya', 'opinion');
  assert.match(found.text, /report/i);
  assert.equal(found.link, `/reports/${report.id}`);
  for (const [message, fact] of [['Did Maya pass the face check?', 'face_check'], ["Show me the recording of Maya's interview", 'recording']]) {
    const r = await about(message, 'Maya', fact);
    assert.match(r.text, /cannot look (?:that|this|it) up/i, message);
    assert.doesNotMatch(r.text, /\b78\b|passed|agreed to/i, message);
  }

  // The interviewer of Maya sees it too, and another interviewer does not.
  const own = await about('What did Maya say about testing?', 'Maya', 'transcript', { words: 'testing' }, c.panel[0]);
  assert.deepEqual(names(own), [lines[3], lines[7]]);
  assert.equal(own.tool, 'interview_facts');
  const stranger = await about('What did Maya say about testing?', 'Maya', 'transcript', { words: 'testing' }, c.panel[1]);
  assert.deepEqual(names(stranger), []);
  for (const line of [lines[3], lines[7]]) assert.ok(!all(stranger).includes(line));

  assert.ok(sent.length > 10);
  for (const line of lines) assert.ok(!sent.some((x) => x.text.includes(line)), `sent to a model: ${line}`);
});

// ---- AC-61: the set-up of the company -----------------------------------------------------------------------------------------------

test('S6.AC-61 credits, invoices, keys and webhooks as the settings pages show them', async () => {
  const { admin, jordan, north } = w;
  await withTenant(north, async (tx) => {
    for (const [name, prefix, revoked] of [['Greenhouse sync', 'snx_LIVEab', false], ['Old Lever sync', 'snx_DEADcd', true]] as const) await tx.q(`INSERT INTO ats_api_keys (tenant_id, name, key_prefix, key_hash, last_used_at, revoked_at) VALUES ($1,$2,$3,$4, NOW() - INTERVAL '1 day', CASE WHEN $5 THEN NOW() END)`, [north, name, prefix, `hash-${prefix}`, revoked]);
    const hook = (await tx.one(`INSERT INTO ats_webhooks (tenant_id, target_url, signing_secret_enc) VALUES ($1,'https://hooks.example/in','x') RETURNING id`, [north]))!.id;
    for (const s of ['dead_letter', 'retrying', 'delivered']) await tx.q(`INSERT INTO ats_webhook_deliveries (tenant_id, webhook_id, event_type, payload_json, status) VALUES ($1,$2,'interview.completed','{}',$3)`, [north, hook, s]);
    await tx.q(`INSERT INTO invoices_inr (tenant_id, invoice_number, subtotal_inr, gst_inr, total_inr, status) VALUES ($1,'INV-TEST-7',10000,1800,11800,'pending')`, [north]);
  });
  const company = (message: string, fact: string) => ask(admin, message, { tool: 'company_facts', args: { fact } }), billing = is(await admin.get('/billing'), 200);
  assert.match((await company('How many credits do we have left?', 'credits')).text, new RegExp(`\\b${billing.credits}\\b`));
  const invoices = await company('Show our invoices', 'invoices');
  for (const x of billing.invoices) assert.ok(all(invoices).includes(x.invoice_number), x.invoice_number);
  assert.match(all(invoices), /INV-TEST-7/);
  assert.match(all(invoices), /₹11,800/);
  assert.match(all(invoices), /not paid yet|unpaid|pending/i);
  const keys = await company('Which API keys do we have?', 'api_keys');
  assert.match(all(keys), /Greenhouse sync/);
  assert.match(keys.items.find((x: any) => x.title === 'Old Lever sync').detail, /revoked/i);
  assert.doesNotMatch(keys.items.find((x: any) => x.title === 'Greenhouse sync').detail, /revoked/i);
  assert.doesNotMatch(all(keys), /snx_|LIVEab|DEADcd/);
  const hooks = await company('Did any webhook fail?', 'webhooks');
  assert.match(hooks.text, /\b1\b[^.]*gave up/i);
  assert.match(hooks.text, /\b1\b[^.]*tried again/i);

  const rule = is(await admin.get('/notification-rules'), 200).find((x: any) => x.trigger_event === 'reminder_1h');
  for (const [who, tool] of [[admin, 'company_facts'], [jordan, 'company_facts'], [jordan, 'team_facts']] as const) {
    const r = await ask(who, 'Do reminders go out by WhatsApp?', { tool, args: { fact: 'messages' } });
    assert.match(r.text, rule.whatsapp_enabled ? /^Yes/ : /^No/, r.text);
    assert.match(r.text, /WhatsApp/);
    assert.match(r.text, /reminder/i);
  }
  const no = await ask(jordan, 'Show our invoices', { tool: 'company_facts', args: { fact: 'invoices' } }, 403);
  assert.equal(no.error.code, 'INC_AI_003');
  assert.match(no.error.message, /only organization admins/i);
});

test('S6.AC-61 the questions of the bank, by skill, by other words and by kind', async () => {
  const { jordan, north } = w;
  await withTenant(north, async (tx) => {
    for (const [skills, text, kind] of [[['JavaScript'], 'How do closures work in the browser?', 'technical'], [['Java'], 'What does the garbage collector do?', 'technical'], [['Java'], 'Write a thread safe counter.', 'coding']] as const) await tx.q(`INSERT INTO question_bank (tenant_id, question_type, skill_tags, question_text, sample_answer) VALUES ($1,$2,$3,$4,'A short answer.')`, [north, kind, skills, text]);
  });
  const bank: any[] = is(await jordan.get('/question-bank'), 200), java = bank.filter((q) => q.skill_tags.includes('Java')), look = (message: string, args: Record<string, string>) => ask(jordan, message, { tool: 'list_questions', args });
  const r = await look('Show Java questions from the question bank', { search: 'Java' });
  assert.match(r.text, new RegExp(`\\b${java.length} questions\\b`));
  assert.ok(names(r).includes('What does the garbage collector do?'));
  assert.ok(!names(r).includes('How do closures work in the browser?'));
  assert.match((await look('How many JS questions do we have?', { search: 'JS' })).text, new RegExp(`\\b${bank.filter((q) => q.skill_tags.includes('JavaScript')).length} questions?\\b`));
  const coding = await look('coding questions about Java', { search: 'Java', type: 'coding' });
  assert.deepEqual(names(coding), java.filter((q) => q.question_type === 'coding').map((q) => q.question_text));
  const words = await look('questions about the garbage collector', { search: 'garbage collector' });
  assert.deepEqual(names(words), ['What does the garbage collector do?']);
  assert.match(words.text, /text of the questions/i);
  const none = await look('questions about beekeeping', { search: 'beekeeping' });
  assert.deepEqual(names(none), []);
  assert.match(none.text, /no questions?/i);
  assert.match((await look('How many questions are in the question bank?', {})).text, new RegExp(`\\b${bank.length}\\b`));
});

test('S6.AC-61 the same questions without AI', () => {
  for (const [said, tool, args] of [
    ['Show our invoices', 'company_facts', { fact: 'invoices' }], ['How many credits do we have left?', 'company_facts', { fact: 'credits' }], ['Which API keys do we have?', 'company_facts', { fact: 'api_keys' }], ['Did any webhook fail?', 'company_facts', { fact: 'webhooks' }],
    ['Do reminders go out by WhatsApp?', 'team_facts', { fact: 'messages' }], ['Show Java questions from the question bank', 'list_questions', { search: 'Java' }], ['How many questions are in the question bank?', 'list_questions', {}],
  ] as const) assert.deepEqual([readPlainly(said, '')?.tool, readPlainly(said, '')?.args], [tool, args], said);
});

test('S6.AC-59 the same questions without AI', () => {
  for (const [said, args] of [['What did Maya say about testing?', { candidate: 'Maya', fact: 'transcript', words: 'testing' }], ["Show me Maya's transcript", { candidate: 'Maya', fact: 'transcript' }], ["Show the bookmarks from Maya's interview", { candidate: 'Maya', fact: 'bookmarks' }], ['How was Maya rated on communication?', { candidate: 'Maya', fact: 'ratings' }]] as const) {
    const got = readPlainly(said, '');
    assert.deepEqual([got?.tool, got?.args], ['candidate_facts', args], said);
  }
});
