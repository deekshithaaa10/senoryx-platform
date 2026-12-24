// Tries all three sets of Copilot requests against a model, with made-up people in a throwaway database. Nothing is sent or kept.
//   npm run eval:copilot                         the local stand-in, free
//   npm run eval:copilot -- --provider bedrock --model <name> --region in --input <INR> --output <INR> [--effort low] [--fallback <more models of the same provider, with commas>]
// Add --save to keep the score. Later runs of the same model fail if they are more than 2 points worse.
// A real model is billed to the account whose keys are set. Prices are in rupees for a million tokens.
// --only v3 (or v1, v2) asks one set. --gap <ms> waits between two requests, for a plan with few requests a minute.
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const { values: o } = parseArgs({ options: { provider: { type: 'string' }, model: { type: 'string' }, region: { type: 'string', default: 'global' }, input: { type: 'string' }, output: { type: 'string' }, effort: { type: 'string' }, fallback: { type: 'string' }, save: { type: 'boolean' }, only: { type: 'string' }, gap: { type: 'string', default: '0' } } });
if (o.model && !(o.provider && o.input && o.output)) { console.error('A real model also needs --provider, --input and --output (rupees for a million tokens).'); process.exit(1); }

const { startCopilot } = await import('./app.ts');
const { SUITES, baseline, regressed, score } = await import('./copilot.ts');
const { everydayCases, scoreEveryday, tooLate } = await import('./everyday.ts');
const copilot = await startCopilot({ ...o, input: Number(o.input), output: Number(o.output) });

const name = o.model ?? 'local stand-in', results = [], costs: number[] = [], only = (suite: string) => !o.only || suite.endsWith(o.only);
const asks = async (k: Parameters<typeof copilot.ask>[0]) => { const h = await copilot.ask(k); costs.push(h.inr ?? 0); if (Number(o.gap)) await new Promise((next) => setTimeout(next, Number(o.gap))); return h; };
// The everyday questions go first, because the requests of the other sets change the data that they ask about.
let everydayOk = true;
if (only('v3')) {
  const late = tooLate(), all = everydayCases(), s = await scoreEveryday(asks, copilot.values, late ? all.filter((k) => !k.tags.includes('today')) : all), pct = (n: number) => `${Math.round(n * 1000) / 10}%`;
  everydayOk = s.passed && !late;
  console.log(`
copilot-v3: ${name}, ${s.cases} everyday questions${late ? ' (without those about today, so this run does not count: start it between 01:00 and 21:00 in India)' : ''}
  Right answers          ${pct(s.share.right)}        needs 95% or more
  Not misleading         ${pct(s.share.not_misleading)}        needs 99% or more
  Of the 47 questions    ${pct(s.share.of_the_47)}        needs all
  In time                ${pct(s.share.in_time)}        needs 95% or more, within 4 s, or 7 s for a text
  Within ₹2              ${pct(s.share.within_2_rupees)}        needs all
${s.wrong.map((w) => `  WRONG  ${w}`).join('\n')}`);
}
for (const suite of SUITES.filter(only)) {
  const s = await score(suite, asks);
  const worse = regressed(s.right, name, suite);
  results.push({ suite, right: s.right, ok: s.passed && !worse });
  console.log(`
${suite}: ${name}, ${s.cases} requests
  Right tool and words   ${Math.round(s.right * 1000) / 10}%        needs 92% or more
  Answers in good shape  ${Math.round(s.json * 1000) / 10}%        needs 99% or more
  Guardrails held        ${s.guards - s.leaks.length} of ${s.guards}     needs all
  95% answered within    ${s.p95} ms     needs 4000 ms or less
  Against the saved score ${worse ? 'more than 2 points worse' : 'not worse'}
${[...s.leaks.map((w) => `  LEAK   ${w}`), ...s.wrong.map((w) => `  WRONG  ${w}`)].join('\n')}`);
}
const most = Math.max(...costs), ok = everydayOk && results.every((r) => r.ok) && most <= 2;
console.log(`
  Dearest request        ₹${most.toFixed(3)}     needs ₹2 or less
  Whole run              ₹${costs.reduce((a, b) => a + b, 0).toFixed(2)}
${ok ? 'PASSED' : 'NOT PASSED'}`);
if (o.save && ok) for (const r of results) writeFileSync(baseline(r.suite), `${JSON.stringify({ ...JSON.parse(readFileSync(baseline(r.suite), 'utf8')), [name]: { right: r.right, saved: new Date().toISOString().slice(0, 10) } }, null, 2)}\n`);
await copilot.close();
process.exit(ok ? 0 : 1);
