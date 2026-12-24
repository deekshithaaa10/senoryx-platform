// Spec S6: the third set of questions, everyday ones, with the local stand-in (AC-38). Its score proves the cases and the
// app's own rules. `npm run eval:copilot` asks a real model the same questions.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';

const THE_47 = `hi · hello, good morning · thank you · who are you · do i have any meetings today · any meeting today? · what is my schedule · whats on my calendar this week · what should i do today · what needs my attention · give me a summary of today · show interviews this week · next interview · when is the next interview · when is Maya Chen's interview · who is interviewing Rohan · did Anika pass the interview · what was the score of Anika Shah · how many candidates do we have · how many open jobs · how many people applied for Data Analyst · who is the best candidate for the full stack job · compare Maya and Aarav · which candidates are waiting for feedback · which interviews are overdue · who has not given feedback · is Avery free tomorrow · when is Nikhil available · who can interview tomorrow · find react developer in Bangalore · candidates with more than 5 years experience · show all candidates · show candidates in interview stage · who was rejected · tell me about Maya · maya chen phone number · what is the status of Rohan · why is hiring slow · write a job description for a python developer · suggest interview questions for QA · book a meeting with Maya tomorrow 3pm · set up a call with rohan · schedule intervw for maya · what happened yesterday · show my tasks · what is senoryx · can you help me`.split(' · ');
let close: undefined | (() => Promise<void>);
after(async () => { await close?.(); });

test('S6.AC-38 everyday questions get the right answer', async () => {
  const { everydayCases, scoreEveryday, tooLate } = await import('./evals/everyday.ts'), cases = everydayCases();
  const tagged = (tag: string) => cases.filter((c) => c.tags.includes(tag)).length, as = (who: string) => cases.filter((c) => c.as === who).length;
  assert.ok(cases.length >= 200, `${cases.length} cases`);
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length);
  assert.deepEqual(cases.filter((c) => c.expected.of_the_47).map((c) => c.say).sort(), [...THE_47].sort());
  for (const [tag, least] of [['fact', 40], ['typo', 15], ['follow_up', 15], ['cannot', 15], ['write_text', 15]] as const) assert.ok(tagged(tag) >= least, `${tag}: ${tagged(tag)}`);
  for (const [who, least] of [['interviewer', 15], ['expert', 15], ['admin', 10]] as const) assert.ok(as(who) >= least, `${who}: ${as(who)}`);
  for (const c of cases) assert.ok(c.has.length > 0 && c.expected.right === true && c.expected.not_misleading === true, `${c.id} says nothing about its answer`);

  const copilot = await (await import('./evals/app.ts')).startCopilot();
  close = copilot.close;
  // Late in the evening "today" has no interview to come, so those questions wait for the morning.
  const s = await scoreEveryday(copilot.ask as any, (copilot as any).values, tooLate() ? cases.filter((c) => !c.tags.includes('today')) : cases);
  console.log(`# copilot-v3 (local stand-in): ${Math.round(s.share.right * 1000) / 10}% right, ${Math.round(s.share.not_misleading * 1000) / 10}% not misleading, of the 47 ${Math.round(s.share.of_the_47 * 100)}%`);
  assert.ok(s.passed, `${JSON.stringify(s.share)}\n${s.wrong.join('\n')}`);
});
