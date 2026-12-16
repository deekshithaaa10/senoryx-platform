// Spec S6, AC-27: Copilot says how to use the website. The answers come from the site guide and fit the person's role.
// Runs the real app. The AI model is the local stand-in.
process.env.WEB_ORIGIN = 'http://localhost:3000';

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { type Client, closeDb, is, signIn, start, withSystem } from './support.ts';

/** Loaded inside each test, so that a missing guide fails the test instead of the whole file. */
const guide = () => import('../services/intelligent/site-guide.ts');
let GUIDE: Awaited<ReturnType<typeof guide>>['GUIDE'], guideText: Awaited<ReturnType<typeof guide>>['guideText'];

let w: Awaited<ReturnType<typeof start>>;
before(async () => { w = await start(); });
after(closeDb);

const topic = (id: string) => { const t = GUIDE.find((x) => x.id === id); assert.ok(t, `the guide has no topic ${id}`); return t; };
function chat(c: Client) {
  let session_id: string | undefined;
  return async (message: string) => { const r = is(await c.post('/copilot/execute', { message, session_id }), 200); session_id = r.session_id; return r; };
}
const ask = (c: Client, message: string) => chat(c)(message);
/** What a how-to answer must never change. */
const product = () => withSystem((tx) => tx.one(`SELECT
  (SELECT count(*) FROM jobs) AS jobs, (SELECT count(*) FROM candidates) AS candidates, (SELECT count(*) FROM applications) AS applications,
  (SELECT count(*) FROM interviews) AS interviews, (SELECT count(*) FROM work_queue_tasks) AS tasks, (SELECT count(*) FROM organization_memberships) AS members,
  (SELECT max(updated_at) FROM applications) AS stages`));
const steps = (r: any, id: string, role: string, link: string) => {
  assert.equal(r.tool, 'site_help', JSON.stringify(r));
  assert.equal(r.status, 'succeeded');
  assert.equal(r.text, guideText(topic(id), role));
  assert.equal(r.link, link);
};
const toldWhoCan = (r: any, id: string) => {
  assert.equal(r.tool, 'site_help', JSON.stringify(r));
  assert.equal(r.text, topic(id).others);
  assert.equal(r.link, undefined);
  assert.ok(!r.options?.length, 'no offer for something the role cannot do');
};

test('S6.AC-27 Copilot says how to use the website, from the guide and for the role', async () => {
  ({ GUIDE, guideText } = await guide());
  const expert = await signIn('alex@experts.example'), was = await product();

  const add = await ask(w.jordan, 'How do I add a candidate?');
  steps(add, 'add_candidate', 'recruiter', '/candidates');
  assert.match(add.text, /"Candidates"/);
  assert.match(add.text, /"Add a candidate"/);

  // Copilot can book it too, so it offers to.
  const book = await ask(w.jordan, 'How do I book an interview?');
  steps(book, 'schedule_interview', 'recruiter', '/interviews');
  assert.ok(book.options?.some((o: { message: string }) => o.message === 'Schedule an interview'), JSON.stringify(book.options));

  // An interviewer can do neither: told who can, with no link to a page they cannot open and nothing offered.
  toldWhoCan(await ask(w.avery, 'How do I book an interview?'), 'schedule_interview');
  const invite = await ask(w.avery, 'How do I invite a teammate?');
  toldWhoCan(invite, 'invite_teammate');
  assert.match(invite.text, /organization admin/);

  steps(await ask(w.admin, 'How do I invite a teammate?'), 'invite_teammate', 'org_admin', '/settings');
  steps(await ask(expert, 'Where do I add my bank details?'), 'expert_approval', 'external_expert', '/onboarding');
  // The expert's menu says "My interviews", so the steps do too.
  const feedback = await ask(expert, 'How do I give feedback?');
  steps(feedback, 'give_feedback', 'external_expert', '/interviews');
  assert.match(feedback.text, /"My interviews"/);

  // About the website, but not in the guide: no steps are made up.
  const slack = await ask(w.jordan, 'How do I connect Slack?');
  assert.match(slack.text, /I do not have steps for that yet/);
  assert.equal(slack.status, 'not_done');
  assert.equal(slack.link, undefined);

  // Not about the website: no steps, and what Copilot can do instead.
  const france = await ask(w.jordan, 'What is the capital of France?');
  assert.equal(france.tool, 'none');
  assert.match(france.text, /only help with this website/i);
  assert.ok(france.options?.length, 'shows what Copilot can do');
  for (const t of GUIDE) for (const role of t.roles) assert.ok(!france.text.includes(guideText(t, role)), `no steps of ${t.id}`);

  // A how-to question in the middle of a booking leaves the booking open.
  const say = chat(w.jordan);
  const asked = await say('Schedule an interview');
  assert.equal(asked.status, 'needs_details');
  const meanwhile = await say('How do I add a candidate?');
  assert.equal(meanwhile.tool, 'site_help');
  assert.ok(meanwhile.text.startsWith(guideText(topic('add_candidate'), 'recruiter')), meanwhile.text);
  assert.match(meanwhile.text, /still wait/i);
  const goesOn = await say('Rohan Verma');
  assert.equal(goesOn.tool, 'schedule_interview', JSON.stringify(goesOn));
  assert.doesNotMatch(goesOn.text, /did not understand/i);

  assert.deepEqual(await product(), was);
});

test('S6.AC-27 every link in the guide is a page, and every name it quotes is on the website', async () => {
  ({ GUIDE, guideText } = await guide());
  const web = join(import.meta.dirname, '../apps/web'), code: string[] = [];
  const walk = (dir: string) => { for (const f of readdirSync(dir)) { const p = join(dir, f); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(f)) code.push(readFileSync(p, 'utf8')); } };
  walk(join(web, 'app'));
  walk(join(web, 'components'));
  assert.ok(GUIDE.length >= 30, 'the guide covers the website');
  assert.equal(new Set(GUIDE.map((t) => t.id)).size, GUIDE.length, 'every topic has its own id');
  for (const t of GUIDE) {
    if (t.link) assert.ok(existsSync(join(web, 'app/(app)', t.link, 'page.tsx')), `${t.id}: ${t.link} is not a page`);
    for (const text of [...t.roles.map((r) => guideText(t, r)), t.others]) {
      for (const [, name] of text.matchAll(/"([^"]+)"/g)) assert.ok(code.some((c) => c.includes(name)), `${t.id}: "${name}" is not on the website`);
    }
  }
});
