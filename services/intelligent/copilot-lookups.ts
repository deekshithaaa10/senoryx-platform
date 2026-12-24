import { HIRING, INTERVIEWERS, type Role } from '../../packages/server-kit/http.ts';
import { normalizeSkill } from '../../packages/server-kit/matching.ts';
import { when } from '../../packages/server-kit/records.ts';
import { ask, bareJob, candidate, choices, clean, didYouMean, fits, forJob, job, notADay, pick, pin, pinned, pointedAt, teammate, unpin, type Args, type Call, type Item, type Reply, type Tool } from './copilot-finding.ts';
import { FIRST_DAY, LAST_DAY, OVER, STAGES, andList, clock, dateOf, digits, firstName, gapIn, inside, isCity, longDay, mendYears, nearCities, overDays, placesIn, plural, readCities, readPeriod, readSkills, readStages, readYears, sentence, stageWords, within, withoutSkills, type Period } from './copilot-reading.ts';
import { istDate, toInstant } from './spoken-time.ts';

// The look-ups: people, jobs, tasks, interviews, free times and what was done (S6 section 4). The AI model copied the
// words, and plain rules here turn them into exact conditions (BR-15 to BR-19). A condition that cannot be read is asked
// for. Every number is counted from what the app's own API returned just now.

const TEAM: Role[] = [...HIRING, 'internal_interviewer'];
const hires = (c: Call) => (HIRING as string[]).includes(c.actor.role);
/** The person asks about their own: "do I have", "my". */
const OWN = /\b(?:my|mine|do i|am i|i have|have i|i lead|i['’]m|i['’]ve)\b/i;
/** "The next interview", and not "next week". */
const NEXT = /\bnext\b(?!\s+(?:\d+|few|two|three|four|five|six|seven|weeks?|months?|days?|year|quarter|mon|tue|wed|thu|fri|sat|sun))/i;
const HOW_MANY = /\bhow many\b|\bnumber of\b|\bcount\b|\btotal\b/i;
/** The most lines that an answer shows (BR-16). */
const LINES = 8;
/** The API returns no more than this at once, so a number from a list this long is "at least" (BR-16). */
export const MOST = { candidates: 500, interviews: 300, tasks: 200, reports: 300, applications: 1000, questions: 300 };
const atLeast = (cut: boolean, text: string) => (cut ? `at least ${text}` : text);
const number = (said: string | undefined) => { const n = Number(said?.match(/\b(?:top|best|first|last|latest)\s+(\d{1,2})\b|\b(\d{1,2})\s+(?:best|top|strongest)\b/i)?.slice(1).find(Boolean)); return n >= 1 ? n : 0; };

export const taskItem = (t: any): Item => ({
  title: t.title, link: '/queue', is: { type: 'work_queue', id: t.id },
  detail: [t.status === 'completed' ? 'Done' : t.owner ? `With ${t.owner}` : 'Nobody has it yet', t.due_at && t.status !== 'completed' ? `due ${when(t.due_at)}` : ''].filter(Boolean).join(', '),
});
export const personItem = (id: string, title: string, detail: string[]): Item => ({ title, detail: detail.filter(Boolean).join(' · '), link: `/candidates/${id}`, is: { type: 'candidate', id } });
interface Found { id: string; title: string; skills: string[]; years: number | null; place: string | null }
const foundItem = (p: Found, first = '') => personItem(p.id, p.title, [first, p.skills.length ? `Knows ${p.skills.join(', ')}` : '', p.years != null ? plural(p.years, 'year') : '', p.place ?? '']);
const asFound = (p: any): Found => ({ id: p.id, title: p.full_name, skills: p.skills ?? [], years: p.total_experience_yrs == null ? null : Number(p.total_experience_yrs), place: p.current_location });
export const match = (n: number | null | undefined) => (n == null ? 'no match score yet' : `skills match ${Math.round(n)}%`);
const stageOf = (s: string) => (['rejected', 'withdrawn', 'hired', 'shortlisted'].includes(s) ? sentence(s) : `At ${sentence(s)}`);

// ---- People -----------------------------------------------------------------------------------------
/** One condition: the words for one person and for several, and what is not on record for people who are left out. */
interface Condition { name: string; one: string; many: string; fits(p: any): boolean; unknown?(p: any): boolean; missing?: string }
const YEARS_INSIDE = /(?:\b(?:more than|less than|fewer than|over|under|above|below|at least|at most|up to|minimum(?: of)?|maximum(?: of)?|min|max|between)\s+)?\b\d+(?:\.\d+)?\s*(?:\+|plus\b)?\s*(?:(?:-|–|to|and)\s*\d+\s*\+?\s*)?(?:years?|yrs?)\b(?:\s+(?:or more|or less|and above|or above|and below))?(?:['’]? (?:of )?experience)?(?:\s+(?:of|in|with|on))?/i;

const findsSkills = (s: string | undefined) => Boolean(readSkills(s?.replace(/\b(?:no|without|missing)\b/gi, ' '))?.names.length);
/** The conditions that were said. What cannot be read is asked for. */
function conditions(c: Call, a: Args, seen: Set<string> = new Set()): { list: Condition[]; background: string; stages: string[] } {
  // "5 years of React" holds two of them.
  if (a.query && !a.years) { const y = a.query.match(YEARS_INSIDE)?.[0]; if (y) { a.years = y.replace(/\s+(?:of|in|with|on)$/i, ''); a.query = a.query.replace(y, ' ').replace(/\s+/g, ' ').trim() || undefined; } }
  // The same for a city or a stage that the AI model left among the skills: "React developer in Pune", "rejected candidates".
  if (a.query && !a.city) {
    const place = placesIn(a.query).find((w) => isCity(w)) ?? (isCity(a.query.trim()) ? a.query.trim() : undefined);
    if (place) { a.city = place; a.query = a.query.replace(new RegExp(`(?:\\b(?:based |living )?(?:in|from|at|near)\\s+)?${place.replace(/[^\p{L}\p{N} ]/gu, '.')}`, 'iu'), ' ').replace(/\s+/g, ' ').trim() || undefined; }
  }
  if (a.query && !a.stage) { const at = a.query.match(/^(?:who (?:is|was|were|got) |the )?(?:all )?(rejected|short-?listed|hired|withdrawn)(?: (?:candidates?|people|ones))?$/i)?.[1]; if (at) { a.stage = at; a.query = undefined; } }
  const list: Condition[] = [], is = (name: string, says: string, fit: Condition['fits'], more: Partial<Condition> = {}) => list.push({ name, one: `is ${says}`, many: `are ${says}`, fits: fit, ...more });
  // Search by meaning finds what is there, and never what is missing (BR-17).
  if (/^(?:with )?(?:no|without|missing)\b/i.test(a.query ?? '') && !findsSkills(a.query)) ask('I cannot look that up yet. You may find it on this page.', { link: '/candidates' });
  const skills = readSkills(a.query) ?? ask('I can look for skills joined with "and", or joined with "or", but not for a mix of the two or for "not". Which skills should they know?', { need: 'query' });
  if (skills!.names.length) {
    const { names, any } = skills!, says = any ? andList(names).replace(/ and (?=[^,]*$)/, ' or ') : andList(names);
    list.push({ name: names.length > 1 ? 'the skills' : 'the skill', one: `knows ${says}`, many: `know ${says}`, fits: (p) => { const has = readHas(p.skills); return any ? names.some(has) : names.every(has); } });
  }
  if (a.stage && !/^(?:any|all)\b/i.test(a.stage)) {
    const s = readStages(a.stage) ?? ask(`I do not know the stage "${a.stage}". Which one do you mean?`, { need: 'stage', choices: STAGES.map((x) => ({ label: sentence(x), args: { stage: x } })) });
    const mine = forJob(c, a);
    is('the stage', s!.says, (p) => (s!.rest && !p.applications.length) || p.applications.some((x: any) => s!.stages.includes(x.stage) && mine(x)));
  }
  if (a.years) {
    a.years = mendYears(a.years);
    const number = a.years.match(/\d+/)?.[0], said = mendYears(`${c.said ?? ''} ${a.years}`);
    // "Over 40" alone could be about age, so it is never taken for experience (BR-17).
    if (number && !/\b(?:years?|yrs?|experienced?|exp|fresher)\b/i.test(said) && !readSkills(c.said)?.names.length) {
      const label = `${sentence(readYears(a.years)?.says ?? `${number} years of experience`)}`;
      ask(`Do you mean years of experience? I do not choose people by age.`, { need: 'years', choices: [{ label, args: { years: `${a.years} years` } }] });
    }
    const y = readYears(a.years) ?? ask(`I did not understand "${a.years}". How many years of experience? Say it like "more than 5 years" or "3 to 5 years".`, { need: 'years' });
    list.push({ name: 'the years', one: `has ${y!.says}`, many: `have ${y!.says}`, fits: (p) => p.total_experience_yrs != null && y!.fits(Number(p.total_experience_yrs)), unknown: (p) => p.total_experience_yrs == null, missing: 'years of experience' });
  }
  if (a.city) {
    const t = readCities(a.city) ?? ask('Which city?', { need: 'city' });
    is('the city', t!.says, (p) => t!.fits(p.current_location), { unknown: (p) => !p.current_location, missing: 'city' });
  }
  if (a.interviewed) {
    const not = /\b(?:no|not|never|yet)\b/i.test(a.interviewed), says = not ? 'not interviewed yet' : 'interviewed already';
    list.push({ name: 'the interviews', one: `was ${says}`, many: `were ${says}`, fits: (p) => seen.has(p.id) !== not });
  }
  if (a.without) {
    const gap = gapIn(a.without) ?? ask('I cannot look that up yet. You may find it on this page.', { link: '/candidates' }), field: Record<string, (p: any) => unknown> = { 'phone number': (p) => p.phone_e164, email: (p) => p.email, city: (p) => p.current_location, skills: (p) => p.skills?.length, 'years of experience': (p) => p.total_experience_yrs != null };
    list.push({ name: 'the missing detail', one: `has no ${gap} saved`, many: `have no ${gap} saved`, fits: (p) => !field[gap!](p) });
  }
  if (a.added) {
    const s = readPeriod(a.added, c.said ?? '', c.now, true) ?? ask(notADay(a.added), { need: 'added' });
    list.push({ name: 'the dates', one: `was added ${s!.says}`, many: `were added ${s!.says}`, fits: (p) => within(s!, p.created_at) });
  }
  return { list, background: skills!.background || (a.query && !skills!.names.length ? a.query : ''), stages: a.stage ? readStages(a.stage)?.stages ?? [] : [] };
}
const readHas = (saved: string[] | null) => { const have = new Set((saved ?? []).flatMap((s) => readSkills(s)?.names.concat(s) ?? [s]).map((s) => s.toLowerCase())); return (n: string) => have.has(n.toLowerCase()); };
const say = (l: Condition[], n: number) => andList(l.map((x) => (n === 1 ? x.one : x.many)));

const findCandidates: Tool = {
  name: 'find_candidates', args: ['query', 'job', 'stage', 'years', 'city', 'added', 'order', 'interviewed', 'without'], roles: HIRING, reads: true,
  does: 'Find, list or count candidates. query is skills or words about their work, such as "React developers" or "worked in banking". job is a job title. stage is where they stand, such as rejected, hired, "interview stage", active or "not rejected". years is their experience, such as "more than 5 years". city is where they live. added is when they were added, such as "this week". order is "most experience" or "least experience". interviewed is "yes" or "not yet". without is what is not saved about them: phone number, email, city, skills or years. Give each only when said, and none of them for all candidates.',
  cares: /\b(?:reject\w*|short-?list\w*|screening|withdr[ae]wn?|hired|joined|offered|applied|active|interview stage|offer stage|dropped out)\b/i,
  covers: (a) => new RegExp([a.stage ? stageWords(a.stage) : '(?!)', a.job || a.added ? '\\bapplied\\b|\\bappl(?:y|icants?)\\b' : '(?!)', '\\b(?:years?|yrs?) of experience\\b(?! )', a.without ? "\\b(?:without|no|not|missing)\\b|n['’]t\\b" : '(?!)', a.interviewed ? "\\b(?:not|never|yet|interviewed)\\b|n['’]t\\b" : '(?!)'].join('|'), 'i'),
  async run(c, a) {
    const said = c.said ?? '', held: any[] = a.interviewed ? await c.api('GET', '/interviews?view=completed') : [], { list, background, stages } = conditions(c, a, new Set(held.map((i) => i.candidate_id)));
    const only = held.length >= MOST.interviews ? ` I could only check the last ${MOST.interviews} finished interviews.` : '';
    if (a.order) { const r = await byYears(c, a, list, background, stages); return { ...r, text: r.text + only }; }
    if (a.job) return peopleForJob(c, a, list, background, stages);
    if (!list.length && !background) {
      if (c.left?.length) ask(`Which people do you mean? I could not use ${andList(c.left.map((w) => `"${w}"`))} here.`, { need: 'query' });
      if (!said || (/^\W*(?:please\s+)?(?:find|search|look)\b/i.test(said) && !/\ball\b/i.test(said) && !HOW_MANY.test(said))) ask('What should they know, or which job is it for?', { need: 'query' });
      const [{ counts }, rows] = [await c.api('GET', '/overview'), await c.api('GET', '/candidates') as any[]];
      return { text: `You have ${plural(counts.candidates, 'candidate')}.${rows.length ? ' These were added last.' : ''}`, items: rows.slice(0, LINES).map((p) => foundItem(asFound(p))), link: '/candidates' };
    }
    const one = stages.length === 1 ? `?stage=${stages[0]}` : '', rows: any[] = list.length ? await c.api('GET', `/candidates${one}`) : [], cut = rows.length >= MOST.candidates, all = rows.filter((p) => list.every((x) => x.fits(p)));
    const detail = (p: any) => foundItem(asFound(p), stages.length ? p.applications.filter((x: any) => stages.includes(x.stage)).map((x: any) => `${stageOf(x.stage)} for ${x.job}`).join(', ') : '');
    // What is not on record is said, because these people were not judged.
    const left = list.filter((x) => x.unknown).flatMap((x) => { const n = rows.filter((p) => x.unknown!(p) && list.every((y) => y === x || y.fits(p))).length; return n ? [`${plural(n, `${list.length > 1 ? 'more ' : ''}person has`, `${list.length > 1 ? 'more ' : ''}people have`)} no ${x.missing} saved, so I left them out.`] : []; }).map((s) => s.replace(/people have no city/, 'people have no city'));
    if (background) {
      const found: any[] = (await c.api('GET', `/copilot/search?q=${encodeURIComponent(background.slice(0, 500))}`)).rows, best = list.length ? found.filter((f) => all.some((p) => p.id === f.id)) : found;
      if (best.length) return { text: `The best matches for "${background}"${list.length ? ` among the people who ${say(list, 2)}` : ''} are:${left.length ? ` ${left.join(' ')}` : ''}`, items: best.slice(0, LINES).map((p) => foundItem(p)), link: '/candidates' };
      if (!list.length) return { text: `I found no good match for "${background}" in your candidates.`, link: '/candidates' };
      if (all.length) return { text: `${sentence(atLeast(cut, plural(all.length, 'person', 'people')))} ${say(list, all.length)}. None of them is a close match for "${background}".`, items: all.slice(0, LINES).map(detail), link: '/candidates' };
    }
    if (all.length) return { text: [`${sentence(atLeast(cut, plural(all.length, 'person', 'people')))} ${say(list, all.length)}.`, ...left].join(' ') + only, items: all.slice(0, LINES).map(detail), link: '/candidates' };
    // A city with a typing mistake is offered like a name with one (BR-23).
    const near = a.city ? nearCities(a.city, rows.map((p) => p.current_location ?? '')) : [];
    if (near.length) ask(`Nobody is in ${a.city}. Did you mean ${andList(near).replace(/ and (?=[^,]*$)/, ' or ')}?`, { need: 'city', choices: near.map((n) => ({ label: n, args: { city: n } })) });
    // Nobody meets them all: how many meet all but one (EC-17). One stage may have been asked for alone, so all people are read again.
    const more = one && list.length > 1 ? await c.api('GET', '/candidates') as any[] : rows;
    const without = list.length < 2 ? [] : list.flatMap((x) => { const n = (x.name === 'the stage' ? more : rows).filter((p) => list.every((y) => y === x || y.fits(p))).length; return n ? [`Without ${x.name} it is ${plural(n, 'person', 'people')}.`] : []; });
    return { text: [`Nobody${cut ? ` in the first ${MOST.candidates} that the app gave me` : ''} ${say(list, 1)}.`, ...without, ...left].join(' '), link: '/candidates' };
  },
};

/** Who has the most or the least experience. The years on record decide, and that says nothing about who is better (BR-17). */
async function byYears(c: Call, a: Args, list: Condition[], background: string, stages: string[]): Promise<Reply> {
  const least = /\b(?:least|lowest|fewest)\b/i.test(a.order!), link = '/candidates';
  if (!/\bexperienced?\b|\byears?\b/i.test(a.order!)) ask('I cannot look that up yet. You may find it on this page.', { link });
  const j = a.job ? await job(c, a, 'For which job?') : null, rows: any[] = await c.api('GET', `/candidates${j ? `?job_id=${j.id}` : ''}`), found: any[] | null = background ? (await c.api('GET', `/copilot/search?q=${encodeURIComponent(background.slice(0, 500))}`)).rows : null;
  const all = rows.filter((p) => list.every((x) => x.fits(p)) && (!found || found.some((f) => f.id === p.id))), years = (p: any) => Number(p.total_experience_yrs), known = all.filter((p) => p.total_experience_yrs != null).sort((x, y) => (least ? years(x) - years(y) : years(y) - years(x)) || x.full_name.localeCompare(y.full_name));
  const among = [found ? `the best matches for "${background}"` : list.length || !j ? '' : `the people on ${j.title}`, list.length ? `the people ${j ? `on ${j.title} ` : ''}who ${say(list, 2)}` : ''].filter(Boolean).join(' and '), left = all.length - known.length;
  if (!known.length) return { text: `Nobody${among ? ` among ${among}` : ''} has years of experience saved.`, link };
  const first = known.filter((p) => years(p) === years(known[0])), names = first.length > 4 ? `${first.length} people` : andList(first.map((p) => p.full_name)), cut = rows.length >= MOST.candidates ? ` This is for the first ${MOST.candidates} candidates that the app gave me.` : '';
  return {
    text: `${names} ${first.length === 1 ? 'has' : 'have'} the ${least ? 'least' : 'most'} experience${among ? ` among ${among}` : ''}, ${plural(years(known[0]), 'year')}${first.length > 1 ? ' each' : ''}.${left ? ` ${plural(left, 'person has', 'people have')} no years of experience saved, so I left them out.` : ''}${cut}`, link,
    items: known.slice(0, LINES).map((p) => foundItem(asFound(p), stages.length ? p.applications.filter((x: any) => stages.includes(x.stage)).map((x: any) => `${stageOf(x.stage)} for ${x.job}`).join(', ') : '')), ...(first.length === 1 && { target: { type: 'candidate' as const, id: first[0].id } }),
  };
}

/** People for one job: those who could be added, and those on it already. With a stage, only the people on the job at that stage. */
async function peopleForJob(c: Call, a: Args, list: Condition[], background: string, stages: string[]): Promise<Reply> {
  const j = await c.api('GET', `/jobs/${(await job(c, a, 'For which job?')).id}`), base = { link: `/jobs/${j.id}`, target: { type: 'job' as const, id: j.id as string } };
  // The people on the job are asked for by the job, so that they are found however many candidates there are.
  const here: any[] = await c.api('GET', `/applications?job_id=${j.id}`), theirs: any[] = list.length ? await c.api('GET', `/candidates?job_id=${j.id}`) : [], meets = (l: any[]) => new Set(l.filter((p) => list.every((x) => x.fits(p))).map((p) => p.id as string));
  const fit = meets(theirs), ok = (id: string) => !list.length || fit.has(id), cut = here.length >= MOST.applications || theirs.length >= MOST.candidates;
  if (stages.length) {
    const at = here.filter((x) => stages.includes(x.stage) && ok(x.candidate_id));
    return { ...base, text: at.length ? `${sentence(atLeast(cut, plural(at.length, 'person', 'people')))} on ${j.title} ${say(list, at.length)}.` : `Nobody${cut ? ' that the app gave me' : ''} on ${j.title} ${say(list, 1)}.`, items: at.slice(0, LINES).map((x) => personItem(x.candidate_id, x.full_name, [stageOf(x.stage), match(x.ai_match_score)])) };
  }
  const skills: string[] = j.must_have_skills ?? [], search = async (q: string): Promise<any[]> => (await c.api('GET', `/copilot/search?q=${encodeURIComponent(q.slice(0, 500))}`)).rows;
  // Conditions decide who is shown, and search by meaning puts the nearest first. Only conditions give a number (BR-17).
  const rows: any[] = list.length ? await c.api('GET', '/candidates') : [], all = meets(rows), far = rows.length >= MOST.candidates, sure = list.length > 0 && !background;
  const near = await search(background || a.query || [j.title, ...skills].join(' ')), pool = sure ? [...near.filter((p) => all.has(p.id)), ...rows.filter((p) => all.has(p.id) && !near.some((n) => n.id === p.id)).map(asFound)] : near.filter((p) => !list.length || all.has(p.id));
  const others = pool.filter((p) => !here.some((x) => x.candidate_id === p.id)), more = others.slice(0, 5), judged = Boolean(list.length || background);
  const already = here.filter((x) => !OVER.includes(x.stage) && (!judged || (background ? pool.some((p) => p.id === x.candidate_id) : ok(x.candidate_id))));
  const like = judged ? ' like that' : '', nearest = background ? `"${background}"` : `what ${j.title} asks for`;
  const added = !more.length ? `I found nobody else for it in ${far ? `the first ${MOST.candidates} candidates that the app gave me` : 'your candidates'}.`
    : !sure ? `${more.length === 1 ? `${more[0].title} comes` : 'These people come'} nearest to ${nearest} and could be added.` : `${sentence(atLeast(far, plural(others.length, 'more person', 'more people')))} ${say(list, others.length)} and could be added${others.length === 1 ? `: ${more[0].title}` : ''}.`;
  return {
    ...base, text: `${background ? (already.length ? `On ${j.title} already: ${andList([...already.slice(0, 3).map((x) => x.full_name), ...(already.length > 3 ? ['others'] : [])])}.` : `I found no close match on ${j.title} itself.`)
      : already.length ? `${sentence(atLeast(cut, plural(already.length, `person${like} is`, `people${like} are`)))} on ${j.title} already.` : `Nobody${like} is on ${j.title} yet.`} ${added}`,
    items: [...more.map((p) => foundItem(p, 'Not on this job yet')), ...already.slice(0, LINES - more.length).map((x) => personItem(x.candidate_id, x.full_name, [`On this job, ${x.stage}`, x.ai_match_score == null ? '' : match(x.ai_match_score)]))],
    options: more.slice(0, 2).map((p) => ({ label: `Add ${p.title}`, message: `Add ${p.title} to the ${j.title} job` })),
  };
}

const topCandidates: Tool = {
  name: 'top_candidates', does: 'Rank the people already on one job, best first, also for "who is the best candidate" or "who scored highest". job is the job title.', args: ['job'], roles: HIRING, reads: true,
  covers: () => /\b(?:top|best|first)\s+\d{1,2}\b|\b\d{1,2}\s+(?:best|top|strongest)\b/i,
  async run(c, a) {
    const j = await job(c, a, 'For which job?'), done = { link: `/jobs/${j.id}`, target: { type: 'job' as const, id: j.id as string } }, asked = number(c.said) || 5, show = Math.min(asked, LINES), first = (l: any[]) => (asked > LINES && l.length > LINES ? ` These are the first ${LINES}.` : '');
    const scored: any[] = (await c.api('GET', `/jobs/${j.id}/scoreboard`)).entries, board = scored.filter((e) => !OVER.includes(e.stage)), apps = ((await c.api('GET', `/applications?job_id=${j.id}`)) as any[]).filter((x) => !OVER.includes(x.stage));
    const open = apps.filter((x) => !board.some((e) => e.candidate_id === x.candidate_id)).length, unscored = `${plural(open, 'person', 'people')} on it ${open === 1 ? 'has' : 'have'} no interview score yet.`;
    if (board.length) return { ...done, text: `The ranking of ${j.title} by its weighted interview scores, best first.${open ? ` ${unscored}` : ''}${first(board)} The decision is yours.`, items: board.slice(0, show).map((e) => personItem(e.candidate_id, e.candidate, [`weighted score ${Math.round(e.weighted_total_score)} out of 100 after ${plural(e.rounds_completed, 'interview')}`])) };
    if (!apps.length) return { ...done, text: `Nobody is in progress for ${j.title} right now.` };
    return { ...done, text: `${scored.length ? `Nobody in progress for ${j.title} has an interview score yet` : `Nobody has been interviewed for ${j.title} yet`}, so this compares their skills with the ones the job asks for. ${unscored}${first(apps)} The decision is yours.`, items: apps.slice(0, show).map((x) => personItem(x.candidate_id, x.full_name, [sentence(match(x.ai_match_score)), stageOf(x.stage)])) };
  },
};

/** The last interview score that a candidate has, for one job when it is given (AC-41). */
const lastScore = (p: any, jobTitle?: string) => (p.interviews as any[]).filter((i) => i.score != null && (!jobTitle || i.job === jobTitle)).sort((x, y) => +new Date(y.scheduled_start_at) - +new Date(x.scheduled_start_at))[0];
const compareCandidates: Tool = {
  name: 'compare_candidates', does: 'Put two or three candidates side by side, also for "who is better". candidate, other and third are their names.', args: ['candidate', 'other', 'third'], roles: HIRING, reads: true,
  covers: () => /\b(?:two|three|both|or|\d)\b/i,
  async run(c, a) {
    if (/\bcompare\b/i.test(c.said ?? '') && (c.said ?? '').split(/,|\band\b|\bwith\b|\bvs\.?\b|\bversus\b/i).filter((x) => x.trim()).length > 3) ask('I can compare up to three people at once. Which three?', { need: 'candidate' });
    const people: any[] = [];
    for (const [key, question] of [['candidate', 'Who should I compare?'], ['other', `Who should I compare ${a.candidate ? unpin(a.candidate) : 'them'} with?`], ['third', '']] as const) if (question || a[key]) people.push(await candidate(c, a, question, '', key));
    if (new Set(people.map((p) => p.id)).size < people.length) ask('That is the same person twice. Who else should I compare them with?', { need: 'other' });
    const full = await Promise.all(people.map((p) => c.api('GET', `/candidates/${p.id}`)));
    const active = (p: any): any[] => { const on = p.applications.filter((x: any) => !OVER.includes(x.stage)); return on.length ? on : p.applications; }, shared = active(full[0]).find((x) => full.every((p) => p.applications.some((y: any) => y.job_id === x.job_id)));
    const items = full.map((p) => {
      const apps: any[] = shared ? p.applications.filter((x: any) => x.job_id === shared.job_id) : active(p).slice(0, 2), last = lastScore(p, shared?.job);
      return personItem(p.id, p.full_name, [apps.map((x) => `${x.job}, ${stageOf(x.stage).toLowerCase()}, ${match(x.ai_match_score)}`).join('; ') || 'On no job', p.total_experience_yrs == null ? 'no years of experience saved' : `${plural(Number(p.total_experience_yrs), 'year')} of experience`,
        p.current_location ?? 'no city saved', p.skills.length ? `knows ${p.skills.slice(0, 6).join(', ')}` : 'no skills saved', last ? `interview score ${Math.round(last.score)}${last.round ? ` in ${last.round}` : ''}` : 'no interview score yet']);
    });
    return { text: `${andList(full.map((p) => p.full_name))} side by side${shared ? ` for ${shared.job}` : ', each with their own job, because they are not on the same one'}. The decision is yours.`, items, link: shared ? `/jobs/${shared.job_id}` : '/candidates', ...(shared && { about: { job: shared.job_id } }) };
  },
};

// ---- Jobs ---------------------------------------------------------------------------------------------
const JOB_STATES: [RegExp, string][] = [[/\bopen(?:ed)?\b|\bactive\b|\blive\b|\bhiring\b/, 'open'], [/\bdrafts?\b/, 'draft'], [/\bpaused?\b|\bon hold\b/, 'paused'], [/\bfilled\b/, 'filled'], [/\bclosed?\b/, 'closed']];
/** "Open, not urgent" names a state that is wanted and something that is not. "Not" reaches up to the next comma. */
function jobStates(text: string) {
  const want: string[] = [], not: string[] = [];
  let urgent: boolean | undefined;
  for (const part of text.replace(/\b(?:not (?:yet )?|un)published\b/g, 'draft').split(/[,;]|\bbut\b/)) {
    const at = part.search(/\b(?:not|except|without)\b|n['’]t\b/), [yes, no] = at < 0 ? [part, ''] : [part.slice(0, at), part.slice(at)];
    for (const [re, x] of JOB_STATES) { if (re.test(yes)) want.push(x); if (re.test(no)) not.push(x); }
    if (/\burgent/.test(part)) urgent = /\burgent/.test(yes);
  }
  return { want, not, urgent };
}
const NOBODY = /\b(?:no|without|zero|0)\b.*\b(?:applicants?|candidates?|applications?|people|one)\b|\b(?:nobody|no one)\b|\bempty\b/;
const listJobs: Tool = {
  name: 'list_jobs', args: ['search', 'status', 'city', 'order'], roles: HIRING, reads: true,
  does: 'Show or count jobs. search is words from the title or department. status is open, draft, paused, filled, closed, urgent or "no applicants". city is where the job is. order is "most applicants" or "fewest applicants". Give each only when said.',
  cares: /\b(?:open|drafts?|paused|on hold|filled|closed|urgent)\b/i,
  covers: (a) => (a.status && NOBODY.test(a.status.toLowerCase()) ? /\b(?:without|no|not|nobody|never|zero|yet)\b|n['’]t\b/i : a.status && /\bopen|active/i.test(a.status) ? /\b(?:open|active|live|current(?:ly)?)\b/i : a.status && /\bdraft|publish/i.test(a.status) ? /\b(?:drafts?|not|yet|published)\b|n['’]t\b/i : a.status && /\bpaused?\b|\bon hold\b/i.test(a.status) ? /\b(?:paused?|on hold)\b/i : null),
  async run(c, a) {
    // "In total" and "openings" ask for a number. They are not words of a title.
    if (a.search) a.search = a.search.replace(/\b(?:in )?total\b|\b(?:altogether|overall|openings?|vacanc(?:y|ies))\b/gi, ' ').replace(/\s+/g, ' ').trim() || undefined;
    const s = a.status?.toLowerCase() ?? '', { want, not, urgent } = jobStates(s), nobody = NOBODY.test(s);
    if (s && !/^(?:any|all)\b/.test(s) && !want.length && !not.length && urgent === undefined && !nobody) ask(`I do not know the status "${a.status}". Which jobs do you mean?`, { need: 'status', choices: JOB_STATES.map(([, x]) => ({ label: sentence(x), args: { status: x } })) });
    const city = a.city ? readCities(a.city) ?? ask('Which city?', { need: 'city' }) : null;
    const every: any[] = await c.api('GET', '/jobs'), going = ['open', 'draft', 'paused'], plain = !s && !a.search && !city;
    let rows = every.filter((j) => (want.length ? want.includes(j.status) : not.length || !(urgent !== undefined || nobody || plain) || going.includes(j.status)) && !not.includes(j.status) && (urgent === undefined || (j.urgency === 'urgent') === urgent) && (!city || city.fits(`${j.location ?? ''}, ${j.work_mode === 'remote' ? 'remote' : ''}`)));
    if (nobody) { const on = new Set(((await c.api('GET', '/applications')) as any[]).map((x) => x.job_id)); rows = rows.filter((j) => !j.candidates && !on.has(j.id)); }
    let about = a.search ? ` with "${a.search}" in the title or department` : '';
    if (a.search) {
      const named = rows.filter((j) => fits(a.search!, `${j.title} ${j.department ?? ''}`));
      if (named.length) rows = named; else {
        const near: any[] = (await c.api('GET', `/copilot/search?type=jobs&q=${encodeURIComponent(a.search)}`)).rows;
        rows = near.flatMap((n) => rows.filter((j) => j.id === n.id));
        if (rows.length) about = '';
      }
      if (!about) return { text: `No job has "${a.search}" in its title or department. The best matches by their description are:`, items: rows.slice(0, LINES).map((j) => jobItem(j)), link: '/jobs' };
    }
    const near = a.city && !rows.length ? nearCities(a.city, every.map((j) => j.location ?? '')) : [];
    if (near.length) ask(`You have no jobs in ${a.city}. Did you mean ${andList(near).replace(/ and (?=[^,]*$)/, ' or ')}?`, { need: 'city', choices: near.map((n) => ({ label: n, args: { city: n } })) });
    const kind = [urgent ? 'urgent' : '', want.join(' or '), not.length ? `not ${not.join(' or ')}` : ''].filter(Boolean).join(' '), tail = `${about}${city ? ` ${city.says}` : ''}${nobody ? ' without any applicant' : ''}${urgent === false ? ` that ${rows.length === 1 ? 'is' : 'are'} not urgent` : ''}`;
    // Openings are the positions of the open jobs that nobody was hired for yet.
    const vacant = rows.filter((j) => j.status === 'open').map((j) => Math.max(0, (j.positions_target ?? 0) - (j.hired ?? 0))).filter(Boolean), openings = vacant.reduce((t, n) => t + n, 0);
    const extra = OPENINGS.test(c.said ?? '') && (rows.length || !a.search) ? `${openings ? `${plural(openings, 'opening is', 'openings are')} left on ${plural(vacant.length, 'open job')}` : 'No openings are left on your open jobs'}. ` : '';
    if (a.order && rows.length) {
      const least = /\b(?:least|lowest|fewest)\b/i.test(a.order), by = [...rows].sort((x, y) => (least ? x.candidates - y.candidates : y.candidates - x.candidates)), top = by.filter((j) => j.candidates === by[0].candidates), names = top.length > 4 ? `${top.length} jobs` : andList(top.map((j) => j.title));
      if (!/\b(?:applicants?|applications?|candidates?|people)\b/i.test(a.order)) ask('I can put jobs in order by how many candidates they have. Say it like "Which job has the most applicants?".', { link: '/jobs' });
      return { text: `${names} ${top.length === 1 ? 'has' : 'have'} the ${least ? 'fewest' : 'most'} candidates, ${by[0].candidates}${top.length > 1 ? ' each' : ''}. Rejected and withdrawn people are not counted.`, items: by.slice(0, LINES).map((j) => jobItem(j)), link: '/jobs' };
    }
    const text = plain ? (rows.length ? `You have ${plural(rows.length, 'job')} in progress${rows.some((j) => j.status !== 'open') ? `: ${andList(going.map((x) => [rows.filter((j) => j.status === x).length, x] as const).filter(([n]) => n).map(([n, x]) => `${n} ${x}`))}` : ''}.` : 'You have no jobs in progress.')
      : `${rows.length ? `You have ${rows.length}` : 'You have no'}${kind ? ` ${kind}` : ''} ${rows.length === 1 ? 'job' : 'jobs'}${tail}.`;
    return { text: extra + text, items: rows.slice(0, LINES).map((j) => jobItem(j)), link: '/jobs' };
  },
};
const OPENINGS = /\bopenings?\b|\bvacanc(?:y|ies)\b|\b(?:how many|open|vacant) positions?\b|\bheadcount\b/i;
const jobItem = (j: any): Item => ({ title: j.title, detail: [sentence(j.status), plural(j.candidates, 'candidate'), j.location ?? '', j.urgency === 'urgent' ? 'urgent' : ''].filter(Boolean).join(' · '), link: `/jobs/${j.id}`, is: { type: 'job', id: j.id } });

// ---- The question bank ----------------------------------------------------------------------------------
const QUESTION_KINDS: [RegExp, string][] = [[/\bcod(?:e|ing)\b|\bprogramming\b/i, 'coding'], [/\bsystem[ _-]?design\b/i, 'system_design'], [/\bbehaviou?r/i, 'behavioral'], [/\btechnical\b/i, 'technical'], [/\bstandard\b|\bgeneral\b/i, 'standard'], [/\bcustom\b|\bour own\b/i, 'custom']];
const LEVELS: [RegExp, string][] = [[/\beas(?:y|ier|iest)\b/i, 'easy'], [/\bmedium\b/i, 'medium'], [/\bhard(?:er|est)?\b|\bdifficult\b|\btough(?:er|est)?\b/i, 'hard']];
const listQuestions: Tool = {
  name: 'list_questions', args: ['search', 'type'], roles: HIRING, reads: true,
  does: 'Find or count questions that are saved in the question bank. search is a skill or words of the question, type is technical, coding, behavioral, system design, standard or custom. Give each only when said. Leave out "question bank" itself.',
  covers: () => /\b(?:question )?bank\b|\bquestions?\b|\b(?:easy|medium|hard|difficult|tough)\b/i,
  async run(c, a) {
    // "System design questions" are a kind of question, also when the AI model gives those words as the search.
    const asKind = QUESTION_KINDS.find(([re]) => a.search && !a.search.replace(re, ' ').replace(/\b(?:any|some|all|the|our|interview|questions?)\b/gi, ' ').trim());
    if (asKind && (!a.type || asKind[0].test(a.type))) { a.type = asKind[1]; a.search = undefined; }
    // A kind that only the AI model gives would leave questions out without a word.
    if (a.type && !asKind && c.said && QUESTION_KINDS.some(([re]) => re.test(a.type!)) && !QUESTION_KINDS.some(([re]) => re.test(a.type!) && re.test(c.said!))) a.type = undefined;
    const kind = a.type ? QUESTION_KINDS.find(([re]) => re.test(a.type!))?.[1] ?? ask(`I do not know the kind "${a.type}". Which questions do you mean?`, { need: 'type', choices: ['technical', 'coding', 'behavioral', 'system_design', 'standard'].map((x) => ({ label: sentence(x.replace('_', ' ')), args: { type: x } })) }) : null;
    const all: any[] = await c.api('GET', '/question-bank'), cut = all.length >= MOST.questions, hard = LEVELS.filter(([re]) => re.test(`${a.search ?? ''} ${c.said ?? ''}`)).map(([, l]) => l);
    let search = (a.search ?? '').replace(/\b(?:the )?question ?bank\b|\b(?:interview )?questions?\b/gi, ' ');
    for (const [re] of LEVELS) search = search.replace(re, ' ');
    // "Java coding questions" names a kind beside the skill.
    const more = kind ? undefined : QUESTION_KINDS.slice(0, 4).find(([re]) => re.test(search)), type = kind ?? more?.[1] ?? null;
    search = (more ? search.replace(more[0], ' ') : search).replace(/\s+/g, ' ').trim();
    // A known skill fits only questions that have it, so "Java" does not find JavaScript. Other words are looked for in the text (BR-29).
    // So does a skill that only the company's own questions name. What stands beside a skill is looked for in the text.
    const has = (q: any, n: string) => (q.skill_tags as string[]).some((t) => normalizeSkill(t).toLowerCase() === n.toLowerCase()), skills = readSkills(search), known = skills?.names ?? [], later = withoutSkills(search, known);
    const own = [...new Set(all.flatMap((q) => q.skill_tags as string[]))].filter((t) => inside(t, later) && !known.includes(normalizeSkill(t))), names = skills ? [...known, ...own] : [], any = names.length > 1 && (skills?.any || /\bor\b/i.test(search));
    const beside = own.reduce((t, n) => t.replace(new RegExp(n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), ' '), later), rest = (names.length ? beside.replace(/\b(?:about|on|for|and|or|with|in|of|the|an?|our|any|some|all|both|either|to|using)\b|[^\p{L}\p{N}+#. -]+/giu, ' ') : search).replace(/\s+/g, ' ').trim();
    const rows = all.filter((q) => (!type || q.question_type === type) && (!hard.length || hard.includes(q.difficulty)) && (!names.length || (any ? names.some((n) => has(q, n)) : names.every((n) => has(q, n)))) && (!rest || rest.toLowerCase().split(/\s+/).every((w) => q.question_text.toLowerCase().includes(w.replace(/(?<=.{3})s$/, '')))));
    const about = `${names.length ? ` about ${names.join(any ? ' or ' : ' and ')}` : ''}${rest ? ` with "${rest}" in the text of the questions` : ''}`, kinds = `${hard.length ? `${hard.join(' or ')} ` : ''}${type ? `${type.replace('_', ' ')} ` : ''}`;
    return {
      text: `The question bank has ${rows.length ? atLeast(cut, plural(rows.length, `${kinds}question`)) : `no ${kinds}questions`}${about}.${cut && !rows.length ? ` I could only look through the first ${MOST.questions}.` : ''}`,
      items: rows.slice(0, LINES).map((q) => ({ title: q.question_text, detail: [sentence(q.question_type.replace('_', ' ')), (q.skill_tags as string[]).join(', '), q.difficulty].filter(Boolean).join(' · ') })), link: '/question-bank',
    };
  },
};

// ---- Tasks ---------------------------------------------------------------------------------------------
const late = (t: any, now: Date) => t.due_at && new Date(t.due_at) < now;
/** Which list of tasks is meant. "Not done" is the open one, and null is a "not" that has to be asked about. */
function taskView(a: Args): 'open' | 'mine' | 'completed' | null {
  const v = (a.view ?? '').toLowerCase().replace(NOT_LATE, ' ');
  if (/\bunfinished\b|\bincomplete\b|\b(?:not|never)\b.*\b(?:complet|done|finish|clos)/.test(v)) return 'open';
  if (/\b(?:not|except|without)\b/.test(v)) return null;
  return /\bmine\b|\bmy\b/.test(v) || /^(?:me|myself)$/i.test(a.person ?? '') ? 'mine' : /\bcompleted?\b|\bdone\b|\bfinished\b/.test(v) ? 'completed' : 'open';
}
/** "My tasks", when the AI model passed on nothing at all. */
const MY_TASKS = /\bmy\b(?:\s+\p{L}+){0,2}\s+tasks?\b|\btasks?\b.*\b(?:(?:do|did) i have|i have|for me|to me|are mine)\b|\bdo i have\b.*\btasks?\b|\b(?:from|on) my (?:side|end|plate)\b|\bwait\w* (?:on|for) me\b/iu;
const NOT_LATE = /\bnot (?:yet )?(?:overdue|late)\b/;
const listTasks: Tool = {
  name: 'list_tasks', args: ['view', 'person', 'due'], roles: TEAM, reads: true, resets: { view: ['person', 'due'] },
  does: 'Show or count Work Queue tasks. view is open, mine or completed. Pending means open. person is a teammate whose tasks are meant. due is overdue, or a day or period such as today or "this week".',
  cares: /\b(?:overdue|late|completed|finished|unassigned|urgent)\b/i,
  covers: (a) => new RegExp([taskView(a) === 'completed' ? '\\b(?:finished|completed?|done|closed)\\b' : '\\b(?:pending|open|unfinished|not (?:yet )?(?:done|finished|completed)|to do)\\b', /overdue|late/i.test(`${a.due} ${a.view}`) ? '\\b(?:overdue|urgent|late|past|due|missed|deadline)\\b' : '(?!)'].join('|'), 'i'),
  async run(c, a) {
    const s = `${a.view ?? ''} ${a.due ?? ''}`.toLowerCase(), view = ((!a.view || /^(?:open|pending|unfinished)$/i.test(a.view)) && !a.person && MY_TASKS.test(c.said ?? '') ? 'mine' : taskView(a)) ?? ask('Which tasks do you mean?', { need: 'view', choices: [['Unfinished tasks', 'open'], ['My tasks', 'mine'], ['Finished tasks', 'completed']].map(([label, x]) => ({ label, args: { view: x } })) });
    const early = NOT_LATE.test(s), overdue = !early && /\boverdue\b|\blate\b|\bpast\b.*\bdue\b/.test(s);
    const span = a.due && !overdue && !early ? readPeriod(a.due, c.said ?? '', c.now, view === 'completed') ?? ask(notADay(a.due), { need: 'due' }) : null, who = a.person && view !== 'mine' ? await teammate(c, a, 'person', 'Whose tasks?') : null;
    const all: any[] = await c.api('GET', `/work-queue?view=${view}`), cut = all.length >= MOST.tasks;
    const rows = all.filter((t) => (!who || (view === 'completed' ? t.completed_by === who.id : t.claimed_by_user_id === who.id)) && (!overdue || late(t, c.now)) && (!early || !late(t, c.now)) && (!span || ((view === 'completed' ? t.completed_at : t.due_at) && within(span, view === 'completed' ? t.completed_at : t.due_at))));
    const [one, many] = { open: ['unfinished task', 'unfinished tasks'], mine: ['task of your own', 'tasks of your own'], completed: ['finished task', 'finished tasks'] }[view];
    // A role sees only the tasks of its own teams, and the app gives only so many at once. Both are said, because "none" may not be all.
    const hidden = who && who.id !== c.actor.id && c.actor.role !== 'org_admin' ? ' that you can see' : '', short = cut && !rows.length ? ` in the first ${MOST.tasks} that the app gave me` : '';
    const tail = `${overdue || early ? ` that ${rows.length === 1 ? 'is' : 'are'} ${early ? 'not ' : ''}overdue` : ''}${span ? ` ${view === 'completed' ? 'done' : 'due'} ${span.says}` : ''}${short || hidden}`, n = `${rows.length ? '' : 'no '}${rows.length ? atLeast(cut, plural(rows.length, one, many)) : many}${tail}`;
    return { text: who ? `${who.full_name} has ${n}.` : `There ${rows.length === 1 ? 'is' : 'are'} ${n}.`, items: rows.slice(0, LINES).map((t) => { const i = taskItem(t); return late(t, c.now) && view !== 'completed' ? { ...i, detail: `${i.detail}, overdue` } : i; }), link: '/queue' };
  },
};

// ---- Interviews ------------------------------------------------------------------------------------------
type State = 'planned' | 'missed' | 'running' | 'late' | 'waiting' | 'finished' | 'cancelled' | 'failed' | 'no_show';
/** Where an interview stands now. One rule for every answer, so that two answers never count differently (BR-18). */
export function stateOf(i: any, now: Date): State {
  const over = new Date(i.scheduled_end_at) <= now;
  if (i.status === 'in_progress') return over ? 'late' : 'running';
  if (i.status === 'completed') return i.scorecard_id ? 'finished' : 'waiting';
  return ['cancelled', 'failed', 'no_show'].includes(i.status) ? i.status : over ? 'missed' : 'planned';
}
export const toCome = (i: any, now: Date) => ['planned', 'running', 'late'].includes(stateOf(i, now));
const stateSays = (i: any, now: Date): string => ({
  planned: 'planned', missed: 'its time has passed and it was not finished', running: 'going on now', late: `still running, planned to end at ${clock(i.scheduled_end_at)}`, waiting: `finished, feedback from ${i.interviewer ?? 'the interviewer'} is missing`,
  finished: 'finished', cancelled: 'cancelled', failed: 'failed', no_show: 'somebody did not come',
}[stateOf(i, now)]);
export const interviewItem = (i: any, now: Date, state = true): Item => ({
  title: `${i.candidate}, ${i.round ?? i.job}`, link: `/interviews/${i.id}`, is: { type: 'interview', id: i.id, candidate: i.candidate_id },
  detail: `${when(i.scheduled_start_at)} with ${i.interviewer ?? 'nobody yet'}${state || stateOf(i, now) !== 'planned' ? `, ${stateSays(i, now)}` : ''}`,
});
/** "1 was cancelled, and in 1 somebody did not come." */
const offSays = (rows: any[], now: Date) => { const n = (s: State) => rows.filter((i) => stateOf(i, now) === s).length, [x, f, no] = [n('cancelled'), n('failed'), n('no_show')]; return sentence([x ? `${x} ${x === 1 ? 'was' : 'were'} cancelled` : '', f ? `${f} failed` : '', no ? `in ${no} somebody did not come` : ''].filter(Boolean).join(', and ')); };

const VIEWS: [RegExp, string][] = [[/\bover ?due\b|\bmissed\b|\blate\b/, 'overdue'], [/\bcancel\w*\b|\bno[- _]?shows?\b|\bfailed\b/, 'cancelled'], [/\bdecision\b|\bdecide\w*\b/, 'decision'], [/\bfeedback\b|\bscore ?cards?\b/, 'feedback'], [/\b(?:completed?|finished|done|past|over|held)\b/, 'completed'], [/\b(?:upcoming|coming|scheduled|planned|next|pending|booked|future|open)\b/, 'upcoming'], [/\ball\b|\bany\b/, '']];
/** The view that is meant: '' is every interview, 'unfinished' is one that no list of the app has, and null has to be asked about. */
function viewOf(text: string): string | null {
  const v = text.toLowerCase(), at = v.search(/\b(?:not|never|except|without)\b|n['’]t\b|\bunfinished\b/), rest = v.slice(at);
  // "Without feedback" and "did not come" are what those two lists are about, and no other list turned around.
  if (at < 0 || /\bfeedback\b|\bscore ?cards?\b|\bdeci|\bcome\b/.test(v)) return VIEWS.find(([re]) => re.test(v))?.[1] ?? null;
  return /\bcancel|\bfailed\b/.test(rest) ? '' : /\b(?:in|on) time\b/.test(rest) ? 'overdue' : /\b(?:complet|finish|done\b|held\b|over\b)|\bunfinished\b/.test(rest) ? 'unfinished' : null;
}
const BACK = ['completed', 'feedback', 'decision', 'overdue', 'cancelled'];
const WORDS: Record<string, string> = {
  upcoming: 'upcoming|coming up|scheduled|planned|booked|pending|next|future|still', completed: 'finish(?:ed)?|completed?|done|past|held|took place|conducted|over', feedback: 'feedback|waiting|pending|missing|finished|completed|overdue|without|not|no|yet|submitted|given',
  decision: 'decisions?|decided?|waiting|pending|without|not|reviewed|yet', overdue: 'overdue|late|missed|past|pending|not|never|finished|completed|started|happened|feedback|delayed', cancelled: 'cancell?ed|cancell?ations?|failed|no[- ]shows?|did(?: not|n[\'’]t) (?:come|happen|take place)|come|happen(?:ed)?|missed',
  unfinished: 'unfinished|not|never|yet|finish(?:ed)?|completed?|done|held|over',
};
const listInterviews: Tool = {
  name: 'list_interviews', args: ['view', 'person', 'day', 'job'], roles: INTERVIEWERS, reads: true, resets: { view: ['person', 'day', 'job'] },
  does: 'Show or count interviews, also when they are called meetings, a schedule or a calendar. view is upcoming, completed, feedback (finished, but the interviewer has not given feedback yet, also for "who has not given feedback"), decision (feedback is there, but the recruiter has not decided yet), overdue or cancelled. Leave view out when only a day or period is said. person is who it is with or who leads it. day is a day or period, such as tomorrow, "this week", "Monday to Wednesday" or "Friday morning". job is the title of a job, only when one is named.',
  cares: /\b(?:cancell?ed|overdue|finished|completed|no[- ]shows?|declined|confirmed|accepted)\b/i,
  covers: (a) => { const v = a.view ? viewOf(a.view) ?? '' : a.day ? '' : 'upcoming'; return new RegExp(`\\b(?:${WORDS[v] ?? 'scheduled|planned|booked|next(?= interview)'})\\b${['feedback', 'decision', 'overdue', 'unfinished'].includes(v) ? "|\\b\\w+n['’]t\\b" : ''}`, 'i'); },
  async run(c, a) {
    const view = a.view ? viewOf(a.view) ?? ask(`Which interviews do you mean?`, { need: 'view', choices: [['Upcoming interviews', 'upcoming'], ['Finished interviews', 'completed'], ['Waiting for feedback', 'feedback'], ['Cancelled interviews', 'cancelled']].map(([label, x]) => ({ label, args: { view: x } })) }) : a.day ? '' : 'upcoming', own = hires(c) && OWN.test(c.said ?? ''), said = c.said ?? '';
    const span = a.day ? readPeriod(a.day, said, c.now, BACK.includes(view), true) ?? ask(notADay(a.day), { need: 'day' }) : null, about = span ? ` ${span.says}` : '';
    // "Before Friday" looks forward from today, unless it is about what is over.
    if (span?.from === FIRST_DAY && !BACK.includes(view)) span.from = istDate(c.now);
    if (view === 'decision') return decisions(c, a, span);
    const get = (v: string): Promise<any[]> => c.api('GET', `/interviews?view=${v}`);
    const got = view === 'overdue' ? [...(await get('upcoming')).filter((i) => stateOf(i, c.now) === 'missed'), ...await get('feedback')] : await get(view === 'unfinished' ? 'upcoming' : view || 'all');
    const { rows: people, who } = await ofPerson(c, a, got), { rows: theirs, title } = await ofJob(c, a, people), dated = theirs.filter((i) => !span || within(span, i.scheduled_start_at)), at = (i: any) => new Date(i.scheduled_start_at).getTime();
    let rows = view === 'upcoming' ? dated.filter((i) => toCome(i, c.now)) : view ? dated : dated.filter((i) => !['cancelled', 'failed', 'no_show'].includes(i.status));
    if (!view) rows.sort((x, y) => at(x) - at(y));
    // A list as long as its limit is complete only when it goes back further than the period that was asked for.
    const cut = got.length >= MOST.interviews && !(span && !['upcoming', 'feedback'].includes(view) && istDate(got.at(-1).scheduled_start_at) < span.from), away = view ? [] : dated.filter((i) => !rows.includes(i));
    const led = rows.filter((i) => i.interviewer_user_id === c.actor.id), kind = ({ upcoming: 'upcoming interview', completed: 'finished interview', overdue: 'overdue interview', cancelled: 'interview that did not take place' } as Record<string, string>)[view] ?? 'interview', kinds = view === 'cancelled' ? 'interviews that did not take place' : `${kind}s`;
    const base = { link: '/interviews', items: rows.map((i) => interviewItem(i, c.now, view !== 'upcoming')) };
    if (view === 'upcoming' && !span && NEXT.test(said) && rows.length) return nextOne(c, own && led.length ? led : rows, own && !led.length);

    const tail = `${view === 'feedback' ? ' waiting for feedback' : view === 'unfinished' ? ` that ${rows.length === 1 ? 'is' : 'are'} not finished` : ''}${who ? ` for ${who}` : ''}${title ? ` for ${title}` : ''}${about}`, dates = !BACK.includes(view) || span ? '' : ' This is for all dates.';
    const off = away.length ? ` ${offSays(away, c.now)}.` : view === 'cancelled' && rows.length ? ` ${offSays(rows, c.now)}.` : '', missed = view === 'overdue' ? rows.filter((i) => stateOf(i, c.now) === 'missed').length : 0;
    if (!rows.length && view === 'cancelled') return { text: `No interview${who ? ` of ${who}` : ''}${about}${cut ? ` in the first ${MOST.interviews} that the app gave me` : ''} was cancelled, failed or missed by somebody.`, link: '/interviews' };
    if (!rows.length) return { text: `There are no ${own || !view ? 'interviews' : kinds}${tail}${own ? ', for you or your team' : ''}${cut ? ` in the first ${MOST.interviews} that the app gave me` : ''}.${off}`, link: '/interviews' };
    if (own) { rows = [...led, ...rows.filter((i) => !led.includes(i))]; base.items = rows.map((i) => interviewItem(i, c.now, view !== 'upcoming')); }
    const count = atLeast(cut, plural(rows.length, kind, kinds)), why = view === 'overdue' ? ` ${[missed ? `${missed} ${missed === 1 ? 'was' : 'were'} not finished in time` : '', rows.length > missed ? `${rows.length - missed} ${rows.length - missed === 1 ? 'waits' : 'wait'} for feedback` : ''].filter(Boolean).join(', and ')}.`.replace(/^ (\d)/, ' Of these, $1') : '';
    return { ...base, items: base.items.slice(0, LINES), text: `${own ? `You lead ${led.length || 'none'} of these yourself. Your team has ${count}` : sentence(count)}${tail}.${why}${off}${dates}` };
  },
};
/** The one that starts first, after the ones that are going on. */
function nextOne(c: Call, rows: any[], teams: boolean): Reply {
  const on = rows.filter((i) => stateOf(i, c.now) !== 'planned'), first = rows.find((i) => stateOf(i, c.now) === 'planned');
  return {
    text: [teams ? 'You lead no upcoming interview yourself. This is about your team.' : '', on.length ? `${andList(on.map((i) => i.candidate))} ${on.length === 1 ? 'is' : 'are'} in an interview now.` : '',
      first ? `The next interview is ${first.candidate}, ${first.round ?? first.job}, on ${when(first.scheduled_start_at)}, with ${first.interviewer ?? 'nobody yet'}.` : 'No other interview is planned.'].filter(Boolean).join(' '),
    link: first ? `/interviews/${first.id}` : '/interviews', items: [...on, ...(first ? [first] : [])].slice(0, LINES).map((i) => interviewItem(i, c.now, false)), ...(first && { target: { type: 'interview' as const, id: first.id }, about: { candidate: first.candidate_id } }),
  };
}
/** The interviews for the job they named (BR-18). A title that no interview has is looked for among the jobs, and asked about when it is none. */
async function ofJob(c: Call, a: Args, rows: any[]): Promise<{ rows: any[]; title: string }> {
  if (!a.job) return { rows, title: '' };
  const id = pinned(a.job), heard = bareJob(unpin(a.job)), theirs = rows.filter((i) => (id ? i.job_id === id : fits(heard, i.job ?? '')));
  return { rows: theirs, title: theirs.length ? andList([...new Set(theirs.map((i) => i.job as string))]) : hires(c) ? (await job(c, a, 'For which job?')).title : heard };
}
/** The interviews of the person they named, as the candidate or as the one who leads it. A name that is nowhere is asked about. */
export async function ofPerson(c: Call, a: Args, rows: any[], need = 'person'): Promise<{ rows: any[]; who: string }> {
  const heard = clean(a[need]);
  if (!heard) return { rows, who: '' };
  if (/^(?:me|myself|i|my|mine)$/i.test(heard)) return { rows: rows.filter((i) => i.interviewer_user_id === c.actor.id), who: 'you' };
  const id = pinned(heard) ?? pointedAt(c, heard, 'candidate', { text: 'Who do you mean? Please say their name.', need }), by = (i: any) => (id ? i.candidate_id === id || i.interviewer_user_id === id || i.id === id : fits(heard, i.candidate) || fits(heard, i.interviewer ?? ''));
  const mine = rows.filter(by);
  if (mine.length) return { rows: mine, who: id ? (mine[0].interviewer_user_id === id ? mine[0].interviewer : mine[0].candidate) : heard };
  const all: any[] = await c.api('GET', '/interviews?view=all'), known = all.find(by);
  if (known) return { rows: [], who: id ? (known.interviewer_user_id === id ? known.interviewer : known.candidate) : heard };
  // No interview has this name. A name that is near is offered, and never taken.
  const people = new Map([...all, ...rows].flatMap((i) => [[i.candidate_id, i.candidate], ...(i.interviewer_user_id ? [[i.interviewer_user_id, i.interviewer]] : [])] as [string, string][]));
  if (!id && hires(c) && ((await c.api('GET', `/candidates?search=${encodeURIComponent(heard)}`)) as any[]).some((p) => fits(heard, p.full_name))) return { rows: [], who: heard };
  return id ? { rows: [], who: 'that person' } : didYouMean(heard, 'an interview with somebody', need, [...people].map(([k, name]) => ({ id: k, name })), (x) => x.name);
}
/** Reports that nobody decided on yet. The interviewer recommends, and a recruiter or org admin decides. */
async function decisions(c: Call, a: Args, span: Period | null): Promise<Reply> {
  if (!hires(c)) return ask('Recruiters and organization admins decide after your feedback, so there is nothing for you to decide.', { link: '/interviews' });
  const open = ((await c.api('GET', '/scorecards')) as any[]).filter((s) => !s.human_reviewed_at).map((s) => ({ ...s, interviewer: s.reviewer, interviewer_user_id: s.reviewer_user_id }));
  const { rows: people, who } = await ofPerson(c, a, open), { rows: theirs, title } = await ofJob(c, a, people), rows = theirs.filter((s) => !span || within(span, s.scheduled_start_at)), tail = `${who ? ` for ${who}` : ''}${title ? ` for ${title}` : ''}${span ? `, from interviews ${span.says}` : ''}.`;
  return {
    text: rows.length ? `${sentence(atLeast(rows.length >= MOST.reports, plural(rows.length, 'interview')))} ${rows.length === 1 ? 'waits' : 'wait'} for a decision${tail}` : `No interview waits for a decision${tail}`, link: '/reports',
    items: rows.slice(0, LINES).map((s) => ({ title: `${s.candidate}, ${s.round ?? s.job}`, detail: `Score ${Math.round(s.overall_score)}, ${s.reviewer ?? 'the interviewer'} recommended ${RECOMMENDS[s.recommendation]}`, link: `/reports/${s.id}`, is: { type: 'interview', id: s.interview_id, candidate: s.candidate_id } })),
  };
}
export const RECOMMENDS: Record<string, string> = { advance: 'to move forward', hold: 'to wait', decline: 'not to move forward' };

// ---- Free times -------------------------------------------------------------------------------------------
/** "90 minutes", "an hour" and "half an hour" in minutes, or null. */
export function readMinutes(text: string): number | null {
  const s = digits(text.toLowerCase()).replace(/\ban? (?=(?:hours?|hrs?)\b)/, '1 ').trim();
  if (/^(?:for )?half (?:an? |1 )?(?:hour|hr)$/.test(s)) return 30;
  // "1 hour 30 minutes", "1h 30m", "1 and a half hours" and "1 hour and a half".
  const hours = s.match(/(\d+(?:\.\d+)?)\s*(and a half\s+)?(?:hours?|hrs?|h)\b(\s*and a half)?/), rest = hours ? s.replace(hours[0], ' ') : s, minutes = rest.match(/\d+(?:\.\d+)?/)?.[0];
  return (hours ? Number(hours[1]) * 60 + (hours[2] || hours[3] ? 30 : 0) : 0) + Number(minutes ?? 0) || null;
}
/** Free starts, one every half hour, as the stretches they make together. */
const stretches = (slots: string[], minutes: number) => {
  const out: [number, number][] = [];
  for (const s of slots.map((x) => new Date(x).getTime()).sort((x, y) => x - y)) { const last = out.at(-1), end = s + minutes * 60_000; if (last && s <= last[1]) last[1] = Math.max(last[1], end); else out.push([s, end]); }
  return andList(out.map(([from, to]) => `${clock(new Date(from))} to ${clock(new Date(to))}`));
};
const ONLY_HERE = 'I only know the times saved here and the interviews booked here, not their other calendars.';
const freeTimes: Tool = {
  name: 'free_times', args: ['person', 'day', 'minutes'], roles: HIRING, reads: true,
  does: 'Say when interviewers are free or available to interview, or who can interview on a day. person is the interviewer, left out for all of them. day is a day or period, such as "Friday morning". minutes is how long the interview takes, only if said.',
  covers: () => /\b(?:can|not)\b|n['’]t\b/i,
  async run(c, a) {
    const long = a.minutes ? readMinutes(a.minutes) ?? ask('How many minutes should the interview take?', { need: 'minutes' }) : 60;
    if (long < 10 || long > 120) ask('An interview can take 10 to 120 minutes. How long should it be?', { need: 'minutes' });
    const minutes = Math.max(30, long), today = istDate(c.now), span = a.day ? readPeriod(a.day, c.said ?? '', c.now, false, true) ?? ask(notADay(a.day), { need: 'day' }) : null, part = span?.part ? `, in the ${span.part}` : '', length = long === 60 ? '' : ` for ${long} minutes`;
    const slots = async (id: string, day: string): Promise<{ has_availability: boolean; slots: string[] }> => {
      const r = await c.api('GET', `/interviews/slots?interviewer_id=${id}&date=${day}&minutes=${minutes}`);
      return { ...r, slots: r.slots.filter((s: string) => within({ from: day, to: day, part: span?.part }, s)) };
    };
    if (!a.person) {
      const team = ((await c.api('GET', '/team')) as any[]).filter((t) => t.can_interview && ['internal_interviewer', 'external_expert'].includes(t.role));
      if (!team.length) return { text: 'Nobody on your team is an interviewer yet.', link: '/settings' };
      if (team.length > 20) ask(`You have ${team.length} interviewers. Whose free times do you want to see?`, { need: 'person' });
      if (!span || span.from !== span.to) ask('For which day? I show all interviewers for one day at a time.', { need: 'day', choices: Array.from({ length: 5 }, (_, i) => istDate(c.now.getTime() + i * 86_400_000)).map((d) => ({ label: longDay(d), args: { day: d } })) });
      if (span!.to < today) ask('That day has passed. Which day do you mean?', { need: 'day' });
      const seen = await Promise.all(team.map(async (t) => ({ t, ...await slots(t.id, span!.from) }))), free = seen.filter((x) => x.slots.length), busy = seen.filter((x) => x.has_availability && !x.slots.length), unknown = seen.filter((x) => !x.has_availability), names = (l: typeof seen) => andList(l.map((x) => x.t.full_name));
      return {
        text: [`${free.length ? `${free.length} of ${plural(team.length, 'interviewer')} ${free.length === 1 ? 'is' : 'are'} free` : 'No interviewer is free'}${length} on ${longDay(span!.from)}${part}${free.length ? `: ${names(free)}` : ''}.`, busy.length ? `Not free: ${names(busy)}.` : '', unknown.length ? `No free times are saved for ${names(unknown)}.` : '', ONLY_HERE].filter(Boolean).join(' '),
        items: free.slice(0, LINES).map((x) => ({ title: x.t.full_name, detail: stretches(x.slots, minutes) })), link: '/interviews',
      };
    }
    const who = await teammate(c, a, 'person', 'Whose free times?'), from = span && span.from > today ? span.from : today, week = istDate(new Date(`${from}T12:00:00+05:30`).getTime() + 6 * 86_400_000), to = !span ? week : span.to === LAST_DAY ? week : span.to;
    if (to < today) ask('That day has passed. Which day do you mean?', { need: 'day' });
    const days: string[] = [];
    for (let t = new Date(`${from}T12:00:00+05:30`).getTime(); istDate(t) <= to; t += 86_400_000) days.push(istDate(t));
    if (days.length > 7) ask('I can look at up to 7 days at once. Which days?', { need: 'day' });
    const seen = await Promise.all(days.map(async (d) => ({ d, ...await slots(who.id, d) }))), free = seen.filter((x) => x.slots.length), period = !span ? 'in the next 7 days' : overDays({ from: days[0], to: days.at(-1)! }) + part;
    if (!seen.some((x) => x.has_availability)) return { text: `${who.full_name} has no free times saved, so I do not know whether they are free ${period}. ${ONLY_HERE}`, link: '/interviews' };
    if (days.length === 1) return { text: `${who.full_name} is ${free.length ? `free${length} on ${longDay(days[0])}${part} from ${stretches(free[0].slots, minutes)}` : `not free${length} on ${longDay(days[0])}${part}`}. ${ONLY_HERE}`, link: '/interviews' };
    return { text: `${who.full_name} is ${free.length ? `free${length} on ${plural(free.length, 'day')}` : `not free${length} on any day`} ${period}. ${ONLY_HERE}`, items: free.map((x) => ({ title: longDay(x.d), detail: stretches(x.slots, minutes) })), link: '/interviews' };
  },
};

// ---- What was done ------------------------------------------------------------------------------------------
const PAGES = 5, SEEN_ONLY = ['file_viewed', 'exported', 'viewed'];
const showActivity: Tool = {
  name: 'show_activity', args: ['day', 'person', 'stage'], roles: HIRING, reads: true,
  does: 'Show or count what was done in the past, from the activity history: what happened on a day, what a teammate did, or who was moved to a stage, such as "Who was hired this month?" or "Who joined last week?". day is a day or period. person is the teammate who did it. stage is the stage people were moved to.',
  covers: (a) => (a.stage ? new RegExp(stageWords(a.stage), 'i') : null), cares: /\b(?:hired|rejected|shortlisted|joined|withdrawn|offered)\b/i,
  async run(c, a) {
    // "Who was rejected?" without a day asks who is, and not only who was in the last week.
    if (a.stage && !a.day && !a.person && readStages(a.stage)) return findCandidates.run(c, { stage: a.stage });
    const week = { from: istDate(c.now.getTime() - 6 * 86_400_000), to: istDate(c.now) }, span: Period = a.day ? readPeriod(a.day, c.said ?? '', c.now, true) ?? ask(notADay(a.day), { need: 'day' }) : { ...week, says: overDays(week) };
    if (span.to === LAST_DAY) span.to = week.to;
    if (span.from > week.to) ask('That is still to come, so nothing was done yet. Which day do you mean?', { need: 'day' });
    const who = a.person ? await teammate(c, a, 'person', 'Whose changes?') : null, stage = a.stage ? readStages(a.stage) ?? ask(`I do not know the stage "${a.stage}". Which one do you mean?`, { need: 'stage' }) : null;
    // Newest first, 50 at a time, from the end of the period. The time of the last one is asked for again, because two can share it.
    const seen = new Map<string, any>(); let before = toInstant(istDate(new Date(`${span.to}T12:00:00+05:30`).getTime() + 86_400_000), '00:00').toISOString(), whole = false;
    for (let page = 0; page < PAGES && !whole; page++) {
      const rows: any[] = (await c.api('GET', `/activity?${new URLSearchParams({ ...(who && { actor: who.full_name }), before })}`)).rows;
      for (const r of rows) if (istDate(r.created_at) >= span.from) seen.set(r.id, r);
      whole = rows.length < 50 || istDate(rows.at(-1).created_at) < span.from;
      if (rows.length) before = new Date(new Date(rows.at(-1).created_at).getTime() + 1).toISOString();
    }
    const done = [...seen.values()].filter((r) => !SEEN_ONLY.includes(r.action)), period = span.says, link = '/activity';
    if (!stage) {
      const by = [...new Set(done.map((r) => r.actor_name as string))].map((n) => [n, done.filter((r) => r.actor_name === n).length] as const).sort((x, y) => y[1] - x[1]);
      if (!done.length) return { text: `${who ? `${who.full_name} made no changes` : 'No changes were made'} ${period}.`, link };
      const n = atLeast(!whole, plural(done.length, 'change'));
      return { text: who ? `${who.full_name} made ${n} ${period}.` : `${sentence(n)} ${done.length === 1 ? 'was' : 'were'} made ${period}: ${andList([...by.slice(0, 3).map(([name, k]) => `${k} by ${name ?? 'the app'}`), ...(by.length > 3 ? [`${by.slice(3).reduce((t, x) => t + x[1], 0)} by others`] : [])])}.`, items: done.slice(0, LINES).map((r) => ({ title: r.summary_text, detail: `${r.actor_name ?? 'The app'}, ${when(r.created_at)}` })), link };
    }
    // "Moved Maya Chen from offer to hired for Data Analyst" and "Decided to decline Maya Chen" are how the history writes it.
    const moves = done.flatMap((r) => { const m = r.summary_text.match(/^Moved (.+) from (\w+) to (\w+)(?: for (.+))?$/), d = r.summary_text.match(/^Decided to decline (.+?)(?: \(.*)?$/); return m ? [{ r, name: m[1], to: m[3], job: m[4] ?? '' }] : d ? [{ r, name: d[1], to: 'rejected', job: '' }] : []; }).filter((m) => stage.stages.includes(m.to));
    const people = new Set(moves.map((m) => m.r.entity_type === 'candidate' ? m.r.entity_id : m.name)).size, says = stage.says === 'hired' ? 'hired' : `marked as ${stage.stages.length === 1 ? sentence(stage.stages[0]) : stage.says}`;
    return {
      text: people ? `${sentence(atLeast(!whole, plural(people, 'person was', 'people were')))} ${says} ${period}, by the activity history.` : `Nobody was ${says} ${period}, by the activity history${whole ? '' : ' that the app gave me'}.`, link,
      items: moves.slice(0, LINES).map((m) => ({ title: m.name, detail: [m.job, m.job ? '' : 'Declined after the interview', `by ${m.r.actor_name ?? 'the app'}, ${when(m.r.created_at)}`].filter(Boolean).join(', '), ...(m.r.entity_type === 'candidate' && { link: `/candidates/${m.r.entity_id}`, is: { type: 'candidate' as const, id: m.r.entity_id } }) })),
    };
  },
};

// ---- The day, progress and what slows hiring down ---------------------------------------------------------------
const myDay: Tool = {
  name: 'my_day', does: 'Say what needs doing today: own tasks, overdue tasks, the interviews of today and missing feedback. For "What should I do today?", "What needs my attention?" or "Give me a summary of today".', args: [], roles: INTERVIEWERS, reads: true,
  covers: () => /\btoday\b|\bnow\b|\burgent\b|\bpending\b|\bmorning\b|\bthis week\b(?!)/i,
  async run(c) {
    const queue = (TEAM as string[]).includes(c.actor.role), get = (v: string): Promise<any[]> => c.api('GET', `/interviews?view=${v}`), today = istDate(c.now);
    const mine: any[] = queue ? await c.api('GET', '/work-queue?view=mine') : [], others = (queue ? await c.api('GET', '/work-queue?view=open') as any[] : []).filter((t) => late(t, c.now) && !mine.some((m) => m.id === t.id));
    const coming = await get('upcoming'), now = coming.filter((i) => istDate(i.scheduled_start_at) === today || stateOf(i, c.now) === 'late'), missed = coming.filter((i) => stateOf(i, c.now) === 'missed' && !now.includes(i)), waiting = await get('feedback');
    const undecided = hires(c) ? ((await c.api('GET', '/scorecards')) as any[]).filter((s) => !s.human_reviewed_at) : [], alerts = (await c.api('GET', '/alerts')).unread as number;
    const parts = [mine.length ? plural(mine.length, 'task of your own', 'tasks of your own') : '', others.length ? `${plural(others.length, 'overdue task')} in the queue` : '', now.length ? `${plural(now.length, 'interview')} today` : '', missed.length ? `${plural(missed.length, 'interview')} whose time passed` : '',
      waiting.length ? `${plural(waiting.length, 'finished interview')} without feedback` : '', undecided.length ? `${plural(undecided.length, 'report')} waiting for a decision` : '', alerts ? plural(alerts, 'unread alert') : ''].filter(Boolean);
    const feedback = (i: any): Item => ({ ...interviewItem(i, c.now), detail: `${i.interviewer_user_id === c.actor.id ? 'Your feedback is missing' : `Feedback from ${i.interviewer ?? 'the interviewer'} is missing`}, finished on ${when(i.scheduled_start_at)}` });
    const groups = [mine.map((t) => ({ ...taskItem(t), detail: `Yours${t.due_at ? `, due ${when(t.due_at)}` : ''}${late(t, c.now) ? ', overdue' : ''}` })), others.map((t) => ({ ...taskItem(t), detail: `${taskItem(t).detail}, overdue` })), now.map((i) => interviewItem(i, c.now, false)), waiting.map(feedback), missed.map((i) => interviewItem(i, c.now))];
    // Every kind gets a line before one kind fills them all.
    const room = groups.map((g) => Math.min(g.length, 2)); for (let i = 0; room.reduce((t, n) => t + n, 0) < LINES && i < groups.length;) if (room[i] < groups[i].length) room[i]++; else i++;
    return { text: parts.length ? `${longDay(today)}: ${andList(parts)}.` : `${longDay(today)}: nothing needs you today.`, items: groups.flatMap((g, i) => g.slice(0, room[i])).slice(0, LINES), link: queue ? '/queue' : '/interviews' };
  },
};

/** Where hiring waits. The app keeps no reasons, so none is given (EC-13). */
const hiringDelays: Tool = {
  name: 'hiring_delays', does: 'Show where hiring is waiting or slow, for "why" questions such as "Why is hiring slow?" or "What is blocking us?".', args: [], roles: HIRING, reads: true,
  covers: () => /\b(?:not|slow|late|delayed|stuck|waiting|overdue)\b|n['’]t\b/i,
  async run(c) {
    const get = (v: string): Promise<any[]> => c.api('GET', `/interviews?view=${v}`), going = STAGES.filter((s) => !OVER.includes(s));
    const at = await Promise.all(going.map(async (s) => ({ s, n: ((await c.api('GET', `/candidates?stage=${s}`)) as any[]).length })));
    const waiting = await get('feedback'), missed = (await get('upcoming')).filter((i) => stateOf(i, c.now) === 'missed').length, overdue = ((await c.api('GET', '/work-queue?view=open')) as any[]).filter((t) => late(t, c.now)).length;
    const given = ((await c.api('GET', '/reports/summary?days=30')).interviewers as any[]).filter((x) => x.avg_hours_to_feedback != null && x.feedback_given), n = given.reduce((t, x) => t + x.feedback_given, 0), hours = n ? Math.round(given.reduce((t, x) => t + Number(x.avg_hours_to_feedback) * x.feedback_given, 0) / n) : null;
    return {
      text: ['The app does not record reasons, but it shows where people wait.', waiting.length ? `${sentence(atLeast(waiting.length >= MOST.interviews, plural(waiting.length, 'finished interview')))} ${waiting.length === 1 ? 'has' : 'have'} no feedback yet, the oldest from ${when(waiting[0].scheduled_start_at)}.` : 'No finished interview waits for feedback.',
        `${sentence(plural(missed, 'planned interview'))} passed ${missed === 1 ? 'its' : 'their'} time without being finished.`, `There ${overdue === 1 ? 'is' : 'are'} ${overdue ? plural(overdue, 'overdue task') : 'no overdue tasks'}.`, hours == null ? 'No feedback was given in the last 30 days.' : `Feedback took about ${hours < 1 ? 'an hour or less' : plural(hours, 'hour')} in the last 30 days.`].join(' '),
      items: at.filter((x) => x.n).map((x) => ({ title: sentence(x.s), detail: `${atLeast(x.n >= MOST.candidates, plural(x.n, 'person', 'people'))} at this stage`, link: `/candidates?stage=${x.s}` })), link: '/overview',
    };
  },
};

const recruitmentProgress: Tool = {
  name: 'recruitment_progress', does: 'Say where recruitment stands right now, for one job or for all of them, with how many are at each stage.', args: ['job'], roles: HIRING, reads: true,
  covers: () => /\b(?:now|currently|open|pending)\b/i,
  async run(c, a) {
    const coming: any[] = await c.api('GET', '/interviews?view=upcoming');
    if (!a.job) {
      const { counts: n, pipeline } = await c.api('GET', '/overview'), at = Object.fromEntries(pipeline.map((x: any) => [x.stage, x.n])), past = coming.filter((i) => stateOf(i, c.now) === 'missed').length;
      return {
        text: `You have ${plural(n.open_jobs, 'open job')} with ${plural(n.positions, 'position')} to fill, and ${plural(n.candidates, 'candidate')}, ${n.new_candidates} of them added in the last 7 days. ${plural(n.scheduled, 'interview is', 'interviews are')} planned, ${n.today} of them today${past ? ` and ${past} of them past ${past === 1 ? 'its' : 'their'} time` : ''}. ${plural(n.tasks, 'task is', 'tasks are')} unfinished, ${n.overdue} overdue.`,
        items: STAGES.filter((s) => at[s]).map((s) => ({ title: sentence(s), detail: plural(at[s], 'application') })), link: '/overview',
      };
    }
    const j = await job(c, a, 'For which job?'), apps: any[] = await c.api('GET', `/applications?job_id=${j.id}`), planned = coming.filter((i) => i.job_id === j.id && toCome(i, c.now));
    const at = (s: string) => apps.filter((x) => x.stage === s), names = (l: any[]) => andList([...l.slice(0, 3).map((x) => x.full_name), ...(l.length > 3 ? [`${l.length - 3} more`] : [])]);
    return {
      text: `${j.title} is ${j.status}. ${plural(apps.filter((x) => !OVER.includes(x.stage)).length, 'person is', 'people are')} in progress, and ${at('hired').length} of ${plural(j.positions_target, 'position')} ${j.positions_target === 1 ? 'is' : 'are'} filled. ${plural(apps.length, 'person has', 'people have')} applied in all. ${planned.length ? `${plural(planned.length, 'interview is', 'interviews are')} planned, the next one on ${when(planned[0].scheduled_start_at)} with ${planned[0].candidate}.` : 'No interviews are planned.'}`,
      items: STAGES.filter((s) => at(s).length).map((s) => ({ title: `${sentence(s)}: ${at(s).length}`, detail: names(at(s)) })), link: `/jobs/${j.id}`, target: { type: 'job', id: j.id },
    };
  },
};

export const LOOKUPS: Tool[] = [findCandidates, topCandidates, compareCandidates, listJobs, listTasks, listInterviews, freeTimes, showActivity, myDay, hiringDelays, recruitmentProgress, listQuestions];
export { choices, dateOf, firstName, pick, pin };
