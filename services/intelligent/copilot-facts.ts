import { findSkills } from '../../packages/server-kit/matching.ts';
import { HIRING, INTERVIEWERS, ROLE_LABEL, type Role } from '../../packages/server-kit/http.ts';
import { when } from '../../packages/server-kit/records.ts';
import { ABOUT_EVIDENCE, EVIDENCE, evidence, evidenceCovers } from './copilot-evidence.ts';
import { ask, candidate, choices, clean, fits, job, notADay, onlyTeammate, pick, pin, unpin, type Args, type Call, type Item, type Reply, type Tool } from './copilot-finding.ts';
import { MOST, RECOMMENDS, interviewItem, match, ofPerson, personItem, stateOf, toCome } from './copilot-lookups.ts';
import { DAYS, istDate } from './spoken-time.ts';
import { withoutContacts } from './search-index.ts';
import { NOT_BY_THAT, OVER, andList, dateOf, overDays, personal, plural, readPeriod, readSkills, rupees, sentence, stateWords, within } from './copilot-reading.ts';

// Single facts (S6 section 4). The AI model gives only the id of a fact and the name it is about. The value is read from
// the app's own API at that moment, and the sentence around it is written here, so nothing in it can be made up (BR-16).

interface Fact<T> { id: string; about: string; roles?: Role[]; /** Said when the role may not have it. */ refuses?: string; tell(c: Call, x: T, a: Args): Promise<Reply> | Reply }
const hires = (role: string) => (HIRING as string[]).includes(role);
const idOf = (s?: string) => (s ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
/** Other names that an AI model gives to a fact, for the same fact. What nobody listed here stays unknown and is said to be so. */
const ALSO: Record<string, Record<string, string>> = {
  person: {
    results: 'result score scores interview_result interview_results interview_score pass passed outcome recommendation decision verdict', feedback: 'strengths weaknesses gaps comments interview_feedback', contact: 'phone phone_number mobile mobile_number email email_address contact_details number',
    jobs: 'job stage status application applications', applied: 'source application_date applied_date applied_on', resume: 'cv document documents file files', consent: 'consents permission permissions', whatsapp: 'whatsapp_consent whatsapp_messages', invitation: 'invite invited',
    background: 'city location address place lives home skill skills experience years years_of_experience summary', history: 'timeline changes activity', wanted_salary: 'salary expected_salary salary_expectation expected_ctc', current_salary: 'current_ctc present_salary', notice_period: 'notice', joining_date: 'join_date start_date joining availability', decision_reason: 'reason rejection_reason reject_reason', references: 'reference',
    ratings: 'rating skill_ratings skill_rating criteria', transcript: 'transcription transcripts conversation', bookmarks: 'bookmark marked_moments', opinion: 'candidate_feedback candidate_opinion interview_experience candidate_experience', recording: 'recordings interview_recording video_recording', face_check: 'face face_verification identity_check anti_spoof',
  },
  job: { status: 'state open', rounds: 'round interview_rounds pass_mark passing_score passing_marks', questions: 'question interview_questions', skills: 'skill requirements must_have_skills required_skills', years: 'experience years_of_experience', pay: 'salary ctc budget pay_range salary_range', positions: 'position openings vacancies headcount', target_date: 'deadline closing_date target_fill_date', place: 'location city remote work_mode office', urgent: 'urgency priority', applied: 'applicants applications applicant_count', history: 'timeline changes activity' },
  interview: { when: 'time date day', who: 'interviewer with', answer: 'accepted accept response confirmed', invitation: 'invite invited invitation_status', new_time: 'reschedule reschedule_request new_time_request', background: 'city location skill skills experience years years_of_experience summary', questions: 'question interview_questions', my_feedback: 'feedback', contact: 'phone phone_number mobile email email_address contact_details',
    ratings: 'rating skill_ratings skill_rating criteria', transcript: 'transcription transcripts conversation', bookmarks: 'bookmark marked_moments', opinion: 'candidate_feedback candidate_opinion interview_experience candidate_experience', recording: 'recordings interview_recording video_recording', face_check: 'face face_verification identity_check anti_spoof' },
  team: { members: 'team people teammates member', role: 'roles', email: 'contact email_address', invitations: 'invited invitation', interviews_held: 'interviews held', average_score: 'score scores average', feedback_time: 'response_time', messages: 'message reminders reminder notifications notification message_settings notification_settings channels' },
  company: { spending: 'spend cost costs ai_cost ai_spending', plan: 'subscription billing', interviews_left: 'quota interviews_used usage', retention: 'data_retention', credits: 'credit credit_balance credits_left', invoices: 'invoice bills bill', api_keys: 'api_key keys ats_keys', webhooks: 'webhook webhook_deliveries deliveries', messages: 'message reminders reminder notifications notification message_settings notification_settings channels' },
  me: { me: 'name role email phone profile organization', free_times: 'availability available hours', approval: 'approved', payments: 'payment earnings paid money', import: 'imports last_import' },
};
/** Names that say too little inside other words, as in "state of the art". */
const VAGUE = new Set(['number', 'name', 'state', 'open', 'time', 'day', 'date', 'with', 'changes', 'place', 'home', 'team', 'activity', 'member', 'people', 'paid', 'hours', 'office', 'address']);
/** What a skill that is given as a fact means: "Does Rohan know Kubernetes?" asks what is saved about Rohan. */
const SKILL_OF: Record<string, string> = { person: 'background', interview: 'background', job: 'skills' };
function factIn(group: keyof typeof ALSO, fact?: string): string {
  const id = idOf(fact), own = ALSO[group], exact = id in own ? id : Object.keys(own).find((k) => own[k].split(' ').includes(id));
  if (exact) return exact;
  // The model added words of its own: "feedback from Avery". The longest name in them wins, and then the first (BR-16).
  const words = `_${id.replace(/[^\p{L}\p{N}]+/gu, '_')}_`, at = (n: string) => words.indexOf(`_${n}_`);
  const hit = Object.keys(own).flatMap((k) => [k, ...own[k].split(' ')].filter((n) => !VAGUE.has(n) && at(n) >= 0).map((n) => ({ k, n }))).sort((x, y) => y.n.length - x.n.length || at(x.n) - at(y.n))[0];
  return hit?.k ?? (SKILL_OF[group] && findSkills(fact ?? '').length ? SKILL_OF[group] : id);
}
/** The name of this fact as the tool knows it. */
export const factName = (tool: string, fact?: string) => factIn(({ candidate_facts: 'person', job_facts: 'job', interview_facts: 'interview', team_facts: 'team', company_facts: 'company', my_facts: 'me' } as Record<string, string>)[tool] ?? 'person', fact);
const listed = (facts: { id: string; about: string }[]) => facts.map((f) => `${f.id} (${f.about})`).join('; ');
/** Facts show everything they hold, so "or" and "not" in the question change nothing. */
const LOOSE = /\b(?:not|never|or|without|except)\b|n['’]t\b/i;
/** The app may have it on a page, but Copilot has no look-up for it (BR-21). */
const cannot = (link: string, where = 'You may find it on this page.'): never => ask(`I cannot look that up yet. ${where}`, { link });
const CONTACT_IS_WITH = 'Recruiters and organization admins have the contact details of candidates. Ask one of them.';
const refusal = (facts: Fact<any>[], role: string, a: Args) => { const f = facts.find((x) => x.id === idOf(a.fact)); return f?.roles && !(f.roles as string[]).includes(role) ? f.refuses : undefined; };
const allowed = (facts: Fact<any>[], c: Call, a: Args) => facts.find((x) => x.id === idOf(a.fact) && (!x.roles || (x.roles as string[]).includes(c.actor.role)));

// ---- About a person ----------------------------------------------------------------------------------
/** What the app has no field for. Only these get that sentence, because for them it is certain (BR-21). */
const NO_FIELD: Record<string, string> = {
  wanted_salary: 'the salary they want', current_salary: 'the salary they have now', notice_period: 'their notice period', joining_date: 'the day they can start', decision_reason: 'the reason for a decision', references: 'their references',
};
const MARK_OF = (s: any) => (s.passing_score == null ? 'This round has no pass mark.' : `The pass mark is ${Math.round(s.passing_score)}, so the score ${Number(s.overall_score) > Number(s.passing_score) ? 'is above it' : Number(s.overall_score) === Number(s.passing_score) ? 'meets it' : 'is below it'}.`);
/** After a decision the app keeps the decision in place of the recommendation, so it is never named as the interviewer's (BR-24). */
const VERDICT = (s: any) => (s.human_reviewed_at ? `${s.decided_by ?? 'Somebody who has left'} decided ${RECOMMENDS[s.recommendation]}.` : `${s.reviewer ?? 'The interviewer'} recommended ${RECOMMENDS[s.recommendation]}, and nobody has decided yet.`);
const reportsOf = (c: Call, p: any): Promise<any[]> => Promise.all((p.interviews as any[]).filter((i) => i.scorecard_id).slice(0, 8).map((i) => c.api('GET', `/scorecards/${i.scorecard_id}`)));
const nextOf = (p: any, now: Date) => (p.interviews as any[]).filter((i) => toCome(i, now)).sort((x, y) => +new Date(x.scheduled_start_at) - +new Date(y.scheduled_start_at))[0];
const nextSays = (p: any, now: Date) => { const n = nextOf(p, now); return n ? `The next interview is ${n.round ?? n.job} on ${when(n.scheduled_start_at)}${n.interviewer ? `, with ${n.interviewer}` : ''}.` : 'No interview is planned.'; };
const waitsSay = (p: any, now: Date) => (p.interviews as any[]).filter((i) => stateOf(i, now) === 'waiting').map((i) => `The ${i.round ?? i.job} interview on ${when(i.scheduled_start_at)} is finished, and feedback from ${i.interviewer ?? 'the interviewer'} is missing.`);
/** Years, city, skills and the summary. What is not on record is said. */
const backgroundOf = (name: string, x: { total_experience_yrs?: number | null; current_location?: string | null; skills?: string[]; resume_summary?: string | null }) => [
  `${name} has ${x.total_experience_yrs == null ? 'no years of experience saved' : `${plural(Number(x.total_experience_yrs), 'year')} of experience`}, and ${x.current_location ? `lives in ${x.current_location}` : 'no city is saved'}.`,
  x.skills?.length ? `Skills: ${x.skills.join(', ')}.` : 'No skills are saved.', x.resume_summary ?? '',
].filter(Boolean).join(' ');
/** "Does Rohan know React?" gets its yes or no before the rest. */
const asksSkills = (c: Call, name: string, saved: string[] = []) => {
  const asked = readSkills(c.said)?.names ?? [], has = (n: string) => saved.some((s) => s.toLowerCase() === n.toLowerCase() || readSkills(s)?.names.includes(n)), [yes, no] = [asked.filter(has), asked.filter((n) => !has(n))];
  return [yes.length ? `Yes, ${andList(yes)} ${yes.length === 1 ? 'is' : 'are'} among the skills saved for ${name}.` : '', no.length ? `${andList(no)} ${no.length === 1 ? 'is' : 'are'} not among the skills saved for ${name}.` : ''].filter(Boolean).join(' ');
};
const jobItems = (p: any): Item[] => (p.applications as any[]).slice(0, 8).map((x) => ({ title: x.job, detail: `${sentence(x.stage)}, ${match(x.ai_match_score)}`, link: `/jobs/${x.job_id}`, is: { type: 'job', id: x.job_id } }));
const FROM: Record<string, string> = { manual: 'added by hand', csv_import: 'from a CSV import', ats_api: 'from the connected ATS', copilot: 'added with Copilot' };
const CONSENT: Record<string, string> = { recording_transcription: 'recording and transcription', ai_face_anti_spoof: 'the face check by AI', data_processing_dpdp: 'use of their personal data', gdpr_privacy: 'the privacy notice (GDPR)' };
const SENT: Record<string, string> = { queued: 'is waiting to be sent', sent: 'was sent', delivered: 'was delivered', bounced: 'bounced, so it did not arrive', failed: 'failed, so it did not arrive' };
const sentSays = (m: any) => `${SENT[m.status] ?? `is ${m.status}`} (${{ email: 'email', sms: 'SMS', whatsapp: 'WhatsApp' }[m.channel as string] ?? m.channel}, ${when(m.created_at)})`;
/** The app gives only so many messages at once. */
const MESSAGES = 200;
/**
 * What happened to the invitation of an interview, in words. Other messages about the interview are not the invitation, so it is
 * looked for among the messages that were sent. One interview can have several: one for each channel, and a new one when it was
 * sent again. The last one is told, and when that did not arrive, also the last one that did.
 */
async function invited(c: Call, interview: { id: string }, full: () => Promise<any>): Promise<string> {
  if (!hires(c.actor.role)) { const m = (await full()).invite; return m ? `the last email about it ${sentSays(m)}` : 'no email about it has been sent'; }
  const all: any[] = await c.api('GET', '/notification-deliveries'), own = all.filter((m) => m.trigger_event === 'candidate_invite' && m.entity_id === interview.id), last = own[0], came = own.find((m) => ['sent', 'delivered'].includes(m.status));
  if (!last) return all.length >= MESSAGES ? `there is no invitation for it among the last ${MESSAGES} messages` : 'no invitation has been sent';
  return `the invitation ${sentSays(last)}${last.error_detail ? `. The reason given is: ${last.error_detail}` : ''}${['bounced', 'failed'].includes(last.status) && came ? `. The one before it ${sentSays(came)}` : ''}`;
}
const historyItems = (rows: any[]): Item[] => rows.slice(0, 8).map((r) => ({ title: r.summary_text, detail: `${r.actor_name ?? 'The app'}, ${when(r.created_at)}` }));

const ABOUT_PERSON: Fact<any>[] = [
  { id: 'results', about: 'interview results: did they pass, scores, what the interviewer recommended, what was decided, also for "Should I hire them?"',
    async tell(c, p) {
      const cards = await reportsOf(c, p), open = cards.some((s) => !s.human_reviewed_at), yours = open || /\bshould\b/i.test(c.said ?? '') ? 'The decision is yours.' : '';
      if (!cards.length) return { text: [`${p.full_name} has no result yet.`, ...waitsSay(p, c.now), nextSays(p, c.now)].join(' ') };
      const line = (s: any) => `Score ${Math.round(s.overall_score)} out of 100. ${MARK_OF(s)} ${VERDICT(s)}`;
      return {
        text: [cards.length === 1 ? `${p.full_name}, ${cards[0].round ?? 'interview'} for ${cards[0].job} on ${when(cards[0].scheduled_start_at)}. ${line(cards[0])}` : `${p.full_name} has ${plural(cards.length, 'interview result')}.`, ...waitsSay(p, c.now), nextOf(p, c.now) ? nextSays(p, c.now) : '', yours].filter(Boolean).join(' '),
        items: cards.map((s) => ({ title: `${s.round ?? 'Interview'} for ${s.job}`, detail: `${when(s.scheduled_start_at)}. ${line(s)}`, link: `/reports/${s.id}` })),
      };
    } },
  { id: 'feedback', about: 'what the interviewers wrote: strengths and gaps',
    async tell(c, p) {
      const cards = await reportsOf(c, p);
      if (!cards.length) return { text: [`No feedback is saved for ${p.full_name} yet.`, ...waitsSay(p, c.now)].join(' ') };
      return { text: `Feedback about ${p.full_name} from ${plural(cards.length, 'interview')}.`, items: cards.map((s) => ({ title: `${s.round ?? s.job}, by ${s.reviewer ?? 'the interviewer'}, score ${Math.round(s.overall_score)}`, detail: `Strengths: ${s.strengths || 'nothing written'} To develop: ${s.areas_to_develop || 'nothing written.'}`, link: `/reports/${s.id}` })) };
    } },
  { id: 'contact', about: 'phone number and email', roles: HIRING, refuses: CONTACT_IS_WITH,
    tell: (_, p) => ({ text: `${p.phone_e164 ? `The phone number of ${p.full_name} is ${p.phone_e164}` : `No phone number is saved for ${p.full_name}`}${p.email ? `${p.phone_e164 ? ', and' : '.'} ${p.phone_e164 ? 'the' : 'The'} email is ${p.email}` : ''}.` }) },
  { id: 'jobs', about: 'which jobs they are on and at which stage',
    tell: (_, p) => ({ text: p.applications.length ? `${p.full_name} is on ${plural(p.applications.length, 'job')}: ${andList((p.applications as any[]).slice(0, 8).map((x) => `${x.job} (${sentence(x.stage)})`))}.` : `${p.full_name} is on no job.`, items: jobItems(p) }) },
  { id: 'applied', about: 'when they applied and where they came from',
    tell: (c, p) => ({ text: p.applications.length ? `${p.full_name} applied for ${andList((p.applications as any[]).slice(0, 8).map((x) => `${x.job} on ${when(x.created_at)}, ${FROM[x.source] ?? stateWords(x.source ?? 'added')}`))}.` : `${p.full_name} has not applied for any job. They were added on ${dateOf(p.created_at, c.now)}.` }) },
  { id: 'resume', about: 'whether there is a resume and its file',
    tell(c, p) {
      const docs: any[] = p.documents ?? [], main = docs.find((d) => d.is_primary) ?? docs[0];
      return { text: main ? `Yes, ${p.full_name} has a resume: ${main.file_name}, added on ${dateOf(main.created_at, c.now)}.${docs.length > 1 ? ` There ${docs.length === 2 ? 'is 1 more file' : `are ${docs.length - 1} more files`}.` : ''} Open their page to read it.` : `No resume is saved for ${p.full_name}.` };
    } },
  { id: 'consent', about: 'which permissions they gave, such as recording or use of their data',
    tell(c, p) {
      const latest = new Map<string, any>();
      for (const x of [...(p.consents ?? [])].sort((q: any, r: any) => +new Date(q.recorded_at) - +new Date(r.recorded_at))) latest.set(x.consent_type, x);
      return { text: latest.size ? `${p.full_name}: ${andList([...latest.values()].map((x) => `${x.granted ? 'agreed to' : 'said no to'} ${CONSENT[x.consent_type] ?? stateWords(x.consent_type)} on ${dateOf(x.recorded_at, c.now)} (${when(x.recorded_at)})`))}.` : `No permission is recorded for ${p.full_name} yet.` };
    } },
  { id: 'invitation', about: 'whether the last interview invitation arrived',
    async tell(c, p) {
      const iv = nextOf(p, c.now) ?? p.interviews[0];
      if (!iv) return { text: `${p.full_name} has no interview, so no invitation was sent.` };
      return { text: `${p.full_name}, ${iv.round ?? iv.job} on ${when(iv.scheduled_start_at)}: ${await invited(c, iv, () => c.api('GET', `/interviews/${iv.id}`))}.`, link: `/interviews/${iv.id}` };
    } },
  { id: 'whatsapp', about: 'whether they agreed to WhatsApp messages',
    async tell(c, p) {
      const w = await c.api('GET', `/candidates/${p.id}/whatsapp`);
      return { text: w.stopped_at ? `${p.full_name} asked on ${dateOf(w.stopped_at, c.now)} to get no more messages.` : w.agreed_at ? `Yes, ${p.full_name} agreed to WhatsApp messages. ${w.recorded_by ?? 'A teammate'} recorded it on ${dateOf(w.agreed_at, c.now)}.` : `${p.full_name} has not agreed to WhatsApp messages.${w.phone ? '' : ' No phone number is saved either.'}` };
    } },
  { id: 'background', about: 'skills, years of experience, city, and whether they know something',
    tell: (c, p) => ({ text: [asksSkills(c, p.full_name, p.skills), backgroundOf(p.full_name, p)].filter(Boolean).join(' ') }) },
  { id: 'history', about: 'what was done with them so far',
    async tell(c, p) { const rows: any[] = await c.api('GET', `/timeline/candidate/${p.id}`); return { text: rows.length ? `The latest changes for ${p.full_name}, newest first.` : `Nothing is in the history of ${p.full_name} yet.`, items: historyItems(rows) }; } },
  ...ABOUT_EVIDENCE.map(([id, about]): Fact<any> => ({ id, about, tell: (c, p, a) => evidence(c, a, id, p.full_name, p.interviews) })),
];
const alsoCovers = (a: Args, said: string) => new RegExp(`${LOOSE.source}|${evidenceCovers(idOf(a.fact), a, said)}`, 'i');
const WORDS = 'words, only for the transcript, is what was talked about, copied as said.';

const candidateFacts: Tool = {
  name: 'candidate_facts', args: ['candidate', 'fact', 'words'], roles: HIRING, reads: true,
  does: `Tell one fact about a candidate. fact is one of: ${listed(ABOUT_PERSON)}; or ${Object.keys(NO_FIELD).join(', ')}. For any other detail about a person, give fact in your own word. ${WORDS}`, resets: { fact: ['words'] },
  // Skills, years and the city are all in the answer about somebody's background.
  covers: (a, said) => (idOf(a.fact) === 'background' ? /.+/ : EVIDENCE.includes(idOf(a.fact)) ? alsoCovers(a, said) : LOOSE), refuses: (role, a) => refusal(ABOUT_PERSON, role, a),
  async run(c, a) {
    // "What is Nikhil's email?" does not say that Nikhil is a teammate, and the AI model cannot know it.
    const mate = idOf(a.fact) === 'contact' ? await onlyTeammate(c, a.candidate) : undefined;
    if (mate) return { text: `${mate.full_name} is on your team. ${(await ABOUT_TEAM.find((f) => f.id === 'email')!.tell(c, null, { person: a.candidate })).text}` };
    const who = await candidate(c, a, 'Which candidate?'), p = await c.api('GET', `/candidates/${who.id}`), base = { link: `/candidates/${p.id}`, target: { type: 'candidate' as const, id: p.id as string } };
    if (!a.fact) ask(`What do you want to know about ${p.full_name}?`, { ...base, need: 'fact', choices: [['Interview results', 'results'], ['Phone and email', 'contact'], ['Jobs and stages', 'jobs'], ['Skills and experience', 'background']].map(([label, fact]) => ({ label, args: { fact } })) });
    const id = idOf(a.fact), fact = allowed(ABOUT_PERSON, c, a);
    if (fact) return { ...base, ...await fact.tell(c, p, a) };
    // Why somebody was turned down is not written anywhere, but the score and the feedback are what the decision was made on.
    if (id === 'decision_reason' && (await reportsOf(c, p)).length) {
      const told = (f: string) => ABOUT_PERSON.find((x) => x.id === f)!.tell(c, p, a), [results, feedback] = [await told('results'), await told('feedback')];
      return { ...base, text: `The app has no field for that. This is what it shows about ${p.full_name}. ${results.text}`, items: feedback.items };
    }
    if (NO_FIELD[id]) return { ...base, text: `The app has no field for that. This is what it shows about ${p.full_name}. ${backgroundOf(p.full_name, p)}`, items: jobItems(p) };
    if (personal(`${a.fact} ${c.said ?? ''}`, [p.full_name, unpin(a.candidate ?? '')])) return ask(NOT_BY_THAT);
    return cannot(base.link, `The page of ${p.full_name} may show it.`);
  },
};

// ---- About a job ---------------------------------------------------------------------------------------
/** The pass mark of the round that was named, or of every round. */
function passMarks(said: string, rounds: any[]) {
  const named = rounds.filter((r) => (r.title as string).toLowerCase().split(/[^\p{L}\p{N}]+/u).some((w) => w.length > 3 && !['interview', 'round', 'conversation'].includes(w) && said.toLowerCase().includes(w)));
  return (named.length ? named : rounds).map((r) => (r.passing_score == null ? `${r.title} has no pass mark.` : `The pass mark of ${r.title} is ${Math.round(r.passing_score)}.`)).join(' ');
}
const PLACE: Record<string, string> = { remote: 'remote', hybrid: 'hybrid', onsite: 'at the office', on_site: 'at the office' };
const ABOUT_JOB: Fact<any>[] = [
  { id: 'status', about: 'open, draft, paused, filled or closed', tell: (c, j) => ({ text: `${j.title} is ${j.status === 'draft' ? 'a draft and not published yet' : j.status}.${j.created_at ? ` It was created on ${dateOf(j.created_at, c.now)}.` : ''}` }) },
  { id: 'rounds', about: 'its interview rounds and their pass marks', tell: (c, j) => ({ text: j.rounds.length && /\bpass(?:ing)?\b/i.test(c.said ?? '') ? passMarks(c.said ?? '', j.rounds) : j.rounds.length ? `${j.title} has ${plural(j.rounds.length, 'interview round')}: ${andList(j.rounds.map((r: any) => r.title))}.` : `${j.title} has no interview rounds yet.`, items: j.rounds.slice(0, 8).map((r: any) => ({ title: r.title, detail: [r.duration_minutes ? `${r.duration_minutes} minutes` : '', r.passing_score == null ? 'no pass mark' : `pass mark ${Math.round(r.passing_score)}`, r.kit_status === 'approved' ? 'questions approved' : 'questions not approved yet'].filter(Boolean).join(', ') })) }) },
  { id: 'questions', about: 'how many interview questions are accepted', tell: (_, j) => ({ text: `${j.title} has ${j.questions ? plural(j.questions, 'accepted question') : 'no accepted questions'}${j.rounds.length ? ` over ${plural(j.rounds.length, 'round')}` : ''}.` }) },
  { id: 'skills', about: 'skills it asks for', tell: (_, j) => ({ text: `${j.title} ${j.must_have_skills?.length ? `asks for ${andList(j.must_have_skills)}` : 'has no required skills saved'}.${j.nice_to_have_skills?.length ? ` Good to have: ${andList(j.nice_to_have_skills)}.` : ''}` }) },
  { id: 'years', about: 'years of experience it asks for', tell(_, j) { const [x, y] = [j.experience_min_yrs, j.experience_max_yrs]; return { text: x == null && y == null ? `No years of experience are saved for ${j.title}.` : `${j.title} asks for ${x != null && y != null ? `${x} to ${plural(Number(y), 'year')}` : x != null ? `at least ${plural(Number(x), 'year')}` : `at most ${plural(Number(y), 'year')}`} of experience.` }; } },
  { id: 'pay', about: 'pay range, salary or CTC', tell(_, j) { const [x, y] = [j.ctc_min_inr, j.ctc_max_inr]; return { text: x == null && y == null ? `No pay range is saved for ${j.title}.` : `The pay range of ${j.title} is ${x != null && y != null ? `${rupees(x)} to ${rupees(y)}` : x != null ? `from ${rupees(x)}` : `up to ${rupees(y)}`} a year.` }; } },
  { id: 'positions', about: 'how many positions, and how many openings are left', tell: (_, j) => ({ text: `${j.title} has ${plural(j.positions_target, 'position')}. ${j.hired} ${j.hired === 1 ? 'is' : 'are'} filled, so ${Math.max(0, j.positions_target - j.hired)} ${j.positions_target - j.hired === 1 ? 'is' : 'are'} left.` }) },
  { id: 'target_date', about: 'the date it should be filled by', tell(_, j) { return { text: j.target_fill_date ? `${j.title} should be filled by ${new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${typeof j.target_fill_date === 'string' ? j.target_fill_date.slice(0, 10) : istDate(j.target_fill_date)}T00:00:00Z`))}.` : `No target date is saved for ${j.title}.` }; } },
  { id: 'place', about: 'where it is, and remote, hybrid or office', tell: (_, j) => ({ text: `${j.title} is ${j.location ? `in ${j.location}` : 'without a saved place'}${j.work_mode ? `, ${PLACE[j.work_mode] ?? stateWords(j.work_mode)}` : ''}.` }) },
  { id: 'urgent', about: 'whether it is urgent', tell: (_, j) => ({ text: `${j.urgency === 'urgent' ? 'Yes, ' : 'No, '}${j.title} is ${j.urgency === 'urgent' ? '' : 'not '}marked as urgent.` }) },
  { id: 'applied', about: 'how many people applied',
    async tell(c, j) {
      const apps: any[] = await c.api('GET', `/applications?job_id=${j.id}`), n = (s: string) => apps.filter((x) => x.stage === s).length, going = apps.filter((x) => !OVER.includes(x.stage)).length, over = [[n('hired'), 'hired'], [n('rejected'), 'rejected'], [n('withdrawn'), 'withdrawn']] as const;
      return { text: apps.length ? `${plural(apps.length, 'person has', 'people have')} applied for ${j.title} in all${apps.length >= 1000 ? ', or more' : ''}. ${going} ${going === 1 ? 'is' : 'are'} in progress${over.filter(([k]) => k).map(([k, s]) => `, ${k} ${k === 1 ? 'is' : 'are'} ${s}`).join('')}.` : `Nobody has applied for ${j.title} yet.` };
    } },
  { id: 'history', about: 'what was changed on it', async tell(c, j) { const rows: any[] = await c.api('GET', `/timeline/job/${j.id}`); return { text: rows.length ? `The latest changes for ${j.title}, newest first.` : `Nothing is in the history of ${j.title} yet.`, items: historyItems(rows) }; } },
];
const jobFacts: Tool = {
  name: 'job_facts', args: ['job', 'fact'], roles: HIRING, reads: true,
  does: `Tell one fact about a job. fact is one of: ${listed(ABOUT_JOB)}. For any other detail about a job, give fact in your own word.`,
  covers: (a) => (['skills', 'years', 'place', 'pay'].includes(idOf(a.fact)) ? /.+/ : LOOSE),
  async run(c, a) {
    const row = await job(c, a, 'Which job?'), base = { link: `/jobs/${row.id}`, target: { type: 'job' as const, id: row.id as string } };
    if (!a.fact) ask(`What do you want to know about ${row.title}?`, { ...base, need: 'fact', choices: [['How many applied', 'applied'], ['Skills', 'skills'], ['Pay range', 'pay'], ['Openings left', 'positions']].map(([label, fact]) => ({ label, args: { fact } })) });
    const fact = allowed(ABOUT_JOB, c, a) ?? cannot(base.link, `The page of ${row.title} may show it.`);
    // The list counts people and questions, and the job itself has everything else.
    return { ...base, ...await fact.tell(c, { ...row, ...await c.api('GET', `/jobs/${row.id}`), questions: row.questions, hired: row.hired }, a) };
  },
};

// ---- About an interview -----------------------------------------------------------------------------------
const named = (i: any) => `${i.round ?? 'the interview'} for ${i.job} with ${i.candidate} on ${when(i.scheduled_start_at)}`;
/** The interviews that were meant, the one to come first and then the latest. */
async function meantInterviews(c: Call, a: Args): Promise<any[]> {
  const all: any[] = await c.api('GET', '/interviews?view=all');
  let { rows } = await ofPerson(c, a, all, 'candidate');
  if (!rows.length && a.candidate && hires(c.actor.role)) {
    const p = await candidate(c, a, 'Whose interview?');
    // The app gives only so many interviews at once. The page of the person has all of theirs.
    if (all.length >= MOST.interviews) rows = await Promise.all(((await c.api('GET', `/candidates/${p.id}`)).interviews as any[]).slice(0, 8).map((i) => c.api('GET', `/interviews/${i.id}`)));
    if (!rows.length) ask(`${p.full_name} has no interview yet.`, { link: `/candidates/${p.id}`, target: { type: 'candidate', id: p.id } });
  }
  if (!rows.length) return ask(a.candidate ? 'You have no interview with that person.' : 'There is no interview to tell about.', { link: '/interviews' });
  // The name may be that of the interviewer, and then all of their interviews are meant. A name that candidates have is theirs.
  const heard = clean(a.candidate), one = (l: any[]) => [...new Map(l.map((i) => [i.candidate_id, i])).values()];
  if (heard && one(rows).length > 1) {
    const same = [(n: string) => n.toLowerCase() === heard.toLowerCase(), (n: string) => heard.toLowerCase().split(/\s+/).every((w) => n.toLowerCase().split(/[\s-]+/).includes(w)), (n: string) => fits(heard, n)].map((is) => rows.filter((i) => is(i.candidate))).find((l) => l.length);
    rows = same ?? rows;
  }
  const people = one(rows);
  if (heard && people.length > 1 && people.some((i) => fits(heard, i.candidate))) ask(`Which person do you mean?`, { need: 'candidate', choices: choices(people.map((i) => ({ id: i.candidate_id, name: i.candidate, job: i.job })), 'candidate', (x) => x.name, (x) => x.job) });
  const start = (i: any) => +new Date(i.scheduled_start_at), mine = (l: any[]) => (a.candidate ? l : [...l.filter((i) => i.interviewer_user_id === c.actor.id), ...l.filter((i) => i.interviewer_user_id !== c.actor.id)]);
  const coming = rows.filter((i) => toCome(i, c.now)).sort((x, y) => start(x) - start(y)), gone = rows.filter((i) => !toCome(i, c.now)).sort((x, y) => Number(stateOf(x, c.now) === 'cancelled') - Number(stateOf(y, c.now) === 'cancelled') || start(y) - start(x));
  return [...mine(coming), ...mine(gone)];
}
interface Meant { i: any; list: any[]; full(): Promise<any> }
const ABOUT_INTERVIEW: Fact<Meant>[] = [
  { id: 'when', about: 'when it is, and whether one is planned',
    tell(c, { i, list }) {
      const coming = list.filter((x) => toCome(x, c.now) && x.candidate_id === i.candidate_id);
      return coming.length ? { text: `${coming.length > 1 ? `${i.candidate} has ${coming.length} interviews to come. The first is` : `The interview of ${i.candidate} is`} ${i.round ?? 'the interview'} for ${i.job} on ${when(i.scheduled_start_at)}, with ${i.interviewer ?? 'nobody yet'}.`, items: coming.slice(0, 8).map((x) => interviewItem(x, c.now)) }
        : { text: `${i.candidate} has no interview to come. The last one was ${i.round ?? 'the interview'} for ${i.job} on ${when(i.scheduled_start_at)}.`, items: [interviewItem(i, c.now)] };
    } },
  { id: 'who', about: 'who leads it and who it is with', tell: (_, { i }) => ({ text: `${i.interviewer ?? 'Nobody yet'} ${i.interviewer ? 'leads' : 'is set to lead'} ${named(i)}.` }) },
  { id: 'answer', about: 'whether the interviewer accepted it', tell: (_, { i }) => ({ text: `${i.interviewer ?? 'Nobody'} ${({ accepted: 'has accepted', declined: 'has declined', reassigned: 'was replaced for' } as Record<string, string>)[i.response] ?? 'has not answered yet about'} ${named(i)}.` }) },
  { id: 'invitation', about: 'whether the invitation reached the candidate', async tell(c, { i, full }) { return { text: `${sentence(named(i))}: ${await invited(c, i, full)}.` }; } },
  { id: 'new_time', about: 'whether somebody asked for a new time',
    async tell(_, { i, full }) {
      const moves: any[] = (await full()).reschedules ?? [], who: Record<string, string> = { candidate: 'The candidate', recruiter: 'A recruiter', interviewer: 'The interviewer', org_admin: 'An organization admin' };
      return { text: moves.length ? `A new time was asked for ${moves.length === 1 ? 'once' : `${moves.length} times`} for ${named(i)}.` : `Nobody has asked for a new time for ${named(i)}.`, items: moves.slice(0, 8).map((m) => ({ title: `${who[m.requested_by_role] ?? 'Somebody'}: from ${when(m.old_start_at)}${m.new_start_at ? ` to ${when(m.new_start_at)}` : ''}`, detail: m.reason || 'No reason was given' })) };
    } },
  { id: 'background', about: "the candidate's skills, experience and resume summary", async tell(c, { i, full }) { const f = await full(), about = f.profile ?? {}, summary = about.resume_summary; return { text: [asksSkills(c, i.candidate, about.skills), backgroundOf(i.candidate, { ...about, resume_summary: summary && !hires(c.actor.role) ? withoutContacts(summary) : summary }), `This is for ${named(i)}.`].filter(Boolean).join(' ') }; } },
  { id: 'questions', about: 'the questions to ask in it', async tell(_, { i, full }) { const q: any[] = (await full()).questions ?? []; return { text: q.length ? `${plural(q.length, 'question is', 'questions are')} accepted for ${named(i)}.` : `No questions are accepted yet for ${named(i)}.`, items: q.slice(0, 8).map((x) => ({ title: x.question_text })) }; } },
  { id: 'my_feedback', about: 'the feedback you gave yourself',
    async tell(c, { list }) {
      const own = list.filter((i) => i.interviewer_user_id === c.actor.id), done = own.filter((i) => i.scorecard_id).slice(0, 3), waits = own.filter((i) => stateOf(i, c.now) === 'waiting');
      if (!done.length) return { text: `You have not given feedback${waits.length ? `, and it is missing for ${andList(waits.slice(0, 3).map(named))}` : ' here yet'}.` };
      const cards: any[] = await Promise.all(done.map((i) => c.api('GET', `/scorecards/${i.scorecard_id}`)));
      return { text: `Your latest feedback, for ${andList([...new Set(cards.map((s) => s.candidate as string))])}.`, items: cards.map((s) => ({ title: `${s.candidate}, ${s.round ?? s.job}, score ${Math.round(s.overall_score)}`, detail: `Strengths: ${s.strengths || 'nothing written'} To develop: ${s.areas_to_develop || 'nothing written.'}`, link: `/reports/${s.id}` })) };
    } },
  { id: 'contact', about: "the candidate's phone or email", roles: HIRING, refuses: CONTACT_IS_WITH, async tell(c, { i }) { const p = await c.api('GET', `/candidates/${i.candidate_id}`); return ABOUT_PERSON.find((f) => f.id === 'contact')!.tell(c, p, {}); } },
  ...ABOUT_EVIDENCE.map(([id, about]): Fact<Meant> => ({ id, about, tell: (c, { i, list }, a) => evidence(c, a, id, i.candidate, list.filter((x) => x.candidate_id === i.candidate_id)) })),
];
/** "My next interview" names no person. Without a candidate, the next interview is the one that is told about. */
const NEXT_ONE = /^(?:(?:my|the|our)\s+)?(?:own\s+)?next(?:\s+(?:one|interview|meeting|candidate|person))?$/i;
const interviewFacts: Tool = {
  name: 'interview_facts', args: ['candidate', 'fact', 'day', 'words'], roles: INTERVIEWERS, reads: true,
  does: `Tell one fact about an interview, or about the candidate of your own next interview. candidate is the name of who it is with: leave it out for "my next interview". day only if said. fact is one of: ${listed(ABOUT_INTERVIEW)}. ${WORDS}`,
  resets: { candidate: ['day'], fact: ['words'] },
  covers: (a, said) => { const next = new RegExp(`${LOOSE.source}|\\b(?:next|last)\\b(?!\\s+(?:week|month|year|quarter)s?\\b)`, 'i'); return idOf(a.fact) === 'background' ? /.+/ : EVIDENCE.includes(idOf(a.fact)) ? new RegExp(`${next.source}|${alsoCovers(a, said).source}`, 'i') : next; }, refuses: (role, a) => refusal(ABOUT_INTERVIEW, role, a),
  async run(c, a) {
    if (NEXT_ONE.test(clean(a.candidate))) delete a.candidate;
    const fact = allowed(ABOUT_INTERVIEW, c, { fact: a.fact ?? 'when' }) ?? cannot('/interviews', 'The page of the interview may show it.'), list = await meantInterviews(c, a);
    let rows = list, note = '';
    if (a.day) {
      const span = readPeriod(a.day, c.said ?? '', c.now, fact.id === 'my_feedback') ?? ask(notADay(a.day), { need: 'day' });
      rows = list.filter((i) => within(span, i.scheduled_start_at));
      if (!rows.length) { note = `There is none ${span.says}. `; rows = list; }
    }
    const i = rows[0]; let got: any;
    const r = await fact.tell(c, { i, list: rows, full: async () => (got ??= await c.api('GET', `/interviews/${i.id}`)) }, a);
    if (a.candidate) a.candidate = pin(i.candidate, i.candidate_id);
    return { link: `/interviews/${i.id}`, target: { type: 'interview', id: i.id }, about: { candidate: i.candidate_id }, ...r, text: note + r.text };
  },
};

// ---- About the team ------------------------------------------------------------------------------------------
const labelOf = (role: string) => (ROLE_LABEL[role] ?? role).toLowerCase();
/** Interviews, feedback and scores of the last 365 days, which is as far back as reports go. */
const numbers = async (c: Call, a: Args) => {
  const rows: any[] = (await c.api('GET', '/reports/summary?days=365')).interviewers;
  if (!a.person) return { rows, who: null };
  const who = await memberCalled(c, a);
  return { rows: rows.filter((r) => r.interviewer === who.full_name), who };
};
const members = async (c: Call): Promise<any[]> => (await c.api('GET', '/memberships')).map((m: any) => ({ ...m, id: m.user_id }));
async function memberCalled(c: Call, a: Args) {
  const heard = clean(a.person), all = await members(c);
  if (!heard) return ask('Which teammate?', { need: 'person' });
  if (/^(?:me|myself|i)$/i.test(heard)) return all.find((m) => m.id === c.actor.id) ?? ask('Which teammate?', { need: 'person' });
  const id = heard.match(/<([0-9a-f-]{36})>$/)?.[1], low = heard.toLowerCase();
  const who = id ? all.find((m) => m.id === id) ?? ask('That teammate is no longer there. Who else?', { need: 'person' }) : pick(heard, 'person', all.filter((m) => low.split(/\s+/).every((w) => m.full_name.toLowerCase().split(/[\s-]+/).some((n: string) => n.startsWith(w)))), 'a teammate', (m) => m.full_name, (m) => labelOf(m.role), all);
  a.person = pin(who.full_name, who.id);
  return who;
}
const perPerson = (id: string, about: string, none: string, one: (r: any) => string | null): Fact<null> => ({
  id, about: `${about} in the last 365 days`,
  async tell(c, _, a) {
    const { rows, who } = await numbers(c, a), known = rows.flatMap((r) => { const v = one(r); return v ? [{ r, v }] : []; }), link = '/reports?tab=numbers';
    if (who) return { text: known.length ? `${who.full_name}: ${known[0].v}, in the last 365 days.` : `${who.full_name} ${none} in the last 365 days.`, link };
    return { text: known.length ? `${sentence(about)} in the last 365 days, for ${plural(known.length, 'interviewer')}.` : `Nobody ${none.replace(/^has no/, 'has any')} in the last 365 days.`, items: known.slice(0, 8).map(({ r, v }) => ({ title: r.interviewer, detail: v })), link };
  },
});
// ---- Which messages go out ------------------------------------------------------------------------------------
/** The more exact ones come first, and what they matched is taken out: "an alert when an invitation bounces" is not about the invitation. */
const MESSAGE: [event: string, name: string, words: RegExp][] = [
  ['invite_bounced', 'the alert about an invitation that did not arrive', /(?:\binvit\w*\s+(?:\w+\s+){0,3}?)?(?:\bbounc\w*|\bnot (?:arriv|deliver|reach)\w*|\bn['’]t (?:arrive|reach)\w*)(?:\s+(?:invit\w*|alerts?))?/gi],
  ['overdue_feedback', 'the alert about overdue feedback', /(?:\b(?:reminders?|alerts?|feedback|scorecards?)\s+(?:\w+\s+){0,3}?)?\b(?:overdue|late|missing)\b(?:\s+(?:feedback|scorecards?))?(?:\s+(?:reminders?|alerts?))?/gi],
  ['scheduling_conflict', 'the alert about interviews at the same time', /\bconflict\w*|\bclash\w*|\bat the same time\b/gi], ['candidate_invite', 'the invitation to an interview', /\binvit\w*/gi],
  ['reminder_1h', 'the reminder one hour before an interview', /\bremind\w*/gi], ['scorecard_ready', 'the alert that feedback is ready', /\bfeedback\b|\bscorecards?\b/gi],
];
const messageName = (event: string) => MESSAGE.find(([e]) => e === event)?.[1] ?? '';
const CHANNELS: [column: string, name: string, words: RegExp][] = [['email_enabled', 'email', /\be-?mails?\b/i], ['sms_enabled', 'SMS', /\bsms\b|\btext messages?\b/i], ['whatsapp_enabled', 'WhatsApp', /\bwhats ?app\b/i], ['in_app_enabled', 'an alert in the app', /\bin[- ](?:the )?app\b/i]];
async function whatGoesOut(c: Call): Promise<Reply> {
  const rules = ((await c.api('GET', '/notification-rules')) as any[]).filter((r) => messageName(r.trigger_event)), by = (r: any) => CHANNELS.filter(([k]) => r[k]).map(([, n]) => n), goes = (r: any) => (by(r).length ? `goes out by ${andList(by(r))}` : 'is turned off');
  const askedIn = (s: string) => { let rest = s; return MESSAGE.flatMap(([event, , words]) => { const next = rest.replace(words, ' '), hit = next !== rest; rest = next; return hit ? rules.filter((r) => r.trigger_event === event) : []; }); };
  const wayIn = (s: string) => CHANNELS.filter(([, , re]) => re.test(s));
  // "And the alert about conflicts?" names another message, and keeps the way that was asked about before.
  const now = askedIn(c.typed ?? ''), asked = now.length ? now : askedIn(c.said ?? ''), ways = wayIn(c.typed ?? '').length ? wayIn(c.typed ?? '') : wayIn(c.said ?? ''), [channel] = ways, link = c.actor.role === 'org_admin' ? { link: '/alerts' } : {};
  const [r] = asked, name = r && messageName(r.trigger_event);
  if (asked.length === 1 && ways.length === 1) return { ...link, text: r[channel[0]] ? `Yes, ${name} ${goes(r)}.` : `No, ${name} does not go out by ${channel[1]}. It ${goes(r)}.` };
  if (asked.length) return { ...link, text: asked.map((x) => { const no = by(x).length ? ways.filter(([k]) => !x[k]).map(([, n]) => n) : []; return `${sentence(messageName(x.trigger_event))} ${goes(x)}${no.length ? `, and not by ${andList(no)}` : ''}.`; }).join(' ') };
  const items = rules.map((x) => ({ title: sentence(messageName(x.trigger_event)), detail: by(x).length ? `By ${andList(by(x))}` : 'Turned off' }));
  if (ways.length !== 1) return { ...link, text: 'These messages go out.', items };
  const on = rules.filter((x) => x[channel[0]]);
  return { ...link, text: on.length ? `By ${channel[1]} your company sends ${andList(on.map((x) => messageName(x.trigger_event)))}.` : `Your company sends nothing by ${channel[1]}.`, items };
}
const ABOUT_TEAM: Fact<null>[] = [
  { id: 'members', about: 'who is on the team and in which role',
    async tell(c) {
      const all = (await members(c)).filter((m) => m.status === 'active'), roles = [...new Set(all.map((m) => m.role as string))];
      return { text: `${plural(all.length, 'person is', 'people are')} on your team: ${andList(roles.map((r) => plural(all.filter((m) => m.role === r).length, labelOf(r))))}.`, items: all.slice(0, 8).map((m) => ({ title: m.full_name, detail: ROLE_LABEL[m.role] ?? m.role })) };
    } },
  { id: 'role', about: 'the role of one teammate', async tell(c, _, a) { const m = await memberCalled(c, a); return { text: `${m.full_name} is ${/^[aeio]/.test(labelOf(m.role)) ? 'an' : 'a'} ${labelOf(m.role)}${m.status === 'active' ? '' : m.status === 'invited' ? ', and has not joined yet' : `, and their access is ${m.status}`}.` }; } },
  { id: 'email', about: 'the email of one teammate', async tell(c, _, a) { const m = await memberCalled(c, a), phone = /\b(?:phone|mobile|number|call|whatsapp)\b/i.test(c.said ?? ''); return { text: `${phone ? `The app has no phone number for ${m.full_name}, because it keeps none of teammates. ` : ''}The email of ${m.full_name} is ${m.email}.` }; } },
  { id: 'invitations', about: 'who was invited and has not joined yet', async tell(c) { const open = (await members(c)).filter((m) => m.status === 'invited'); return { text: open.length ? `${plural(open.length, 'invited teammate has', 'invited teammates have')} not joined yet.` : 'Every invited teammate has joined.', items: open.slice(0, 8).map((m) => ({ title: m.full_name, detail: `${ROLE_LABEL[m.role] ?? m.role}, invited on ${when(m.invited_at)}` })) }; } },
  { id: 'messages', about: 'which invitations, reminders and alerts go out, and by email, SMS or WhatsApp', tell: whatGoesOut },
  perPerson('interviews_held', 'interviews held by each interviewer', 'has no finished interview', (r) => (r.interviews ? plural(r.interviews, 'finished interview') : null)),
  perPerson('average_score', 'average score given', 'has no score', (r) => (r.avg_score == null ? null : `average score ${Math.round(r.avg_score)}`)),
  perPerson('feedback_time', 'hours until feedback', 'has no feedback', (r) => (r.avg_hours_to_feedback == null ? null : `feedback after about ${Number(r.avg_hours_to_feedback)} hours`)),
];
/** Who a teammate is, when only a teammate has this name. */
export async function aboutMate(c: Call, name: string | undefined): Promise<Reply | undefined> {
  const mate = await onlyTeammate(c, name);
  if (!mate) return undefined;
  const say = async (id: string) => (await ABOUT_TEAM.find((f) => f.id === id)!.tell(c, null, { person: name })).text;
  return { text: `${mate.full_name} is on your team, not a candidate. ${await say('role')} ${await say('email')}` };
}
const teamFacts: Tool = {
  name: 'team_facts', args: ['fact', 'person'], roles: HIRING, reads: true,
  does: `Tell a fact about teammates and interviewers. person is the teammate, only if one is named. fact is one of: ${listed(ABOUT_TEAM)}.`, covers: () => LOOSE,
  async run(c, a) {
    const link = c.actor.role === 'org_admin' ? '/settings' : '/overview', fact = allowed(ABOUT_TEAM, c, { fact: a.fact ?? 'members' }) ?? cannot(link, c.actor.role === 'org_admin' ? 'Settings has the team page.' : 'An organization admin can look at the team page.');
    return { ...(c.actor.role === 'org_admin' && { link }), ...await fact.tell(c, null, a) };
  },
};

// ---- About the company ----------------------------------------------------------------------------------------
const KINDS: Record<string, string> = { llm_inference: 'AI answers', llm: 'AI answers', embedding: 'AI search', stt: 'speech to text', transcription: 'speech to text' };
/** The states that are asked for. An unpaid invoice is one that waits, or whose payment failed. */
const INVOICES: [RegExp, string[]][] = [
  [/\bfail(?:ed|ing)?\b/i, ['failed']], [/\brefund(?:ed|s)?\b/i, ['refunded']], [/\bunpaid\b|\bn(?:ot|ever)\b[^.?!]*\bpaid\b|n['’]t\b[^.?!]*\bpaid\b|\byet to be paid\b|\bto pay\b|\bdue\b|\bowe\b|\boutstanding\b/i, ['pending', 'failed']], [/\b(?:pending|open)\b/i, ['pending']],
  [/\bpaid (?:invoices?|bills?|ones?)\b|\binvoices? (?:that|which) (?:are|were|we) (?:already )?paid\b/i, ['paid']],
];
const ABOUT_COMPANY: Fact<null>[] = [
  { id: 'spending', about: 'what was spent on AI and other providers this month',
    async tell(c) {
      const today = istDate(c.now), u = await c.api('GET', `/reports/usage?from=${today.slice(0, 8)}01&to=${today}`), kinds: any[] = u.months.at(-1)?.kinds ?? [];
      return { text: `Your company spent ${rupees(u.total_inr)} on AI and other providers this month, from 1 ${dateOf(c.now, c.now).split(' ')[1]} to today.${u.unpriced_records ? ` ${plural(u.unpriced_records, 'record has', 'records have')} no price and ${u.unpriced_records === 1 ? 'is' : 'are'} left out.` : ''}`, items: kinds.slice(0, 8).map((k) => ({ title: sentence(KINDS[k.kind] ?? stateWords(k.kind)), detail: rupees(k.inr) })), link: '/reports?tab=numbers' };
    } },
  { id: 'plan', about: 'the plan of the company', async tell(c) { const b = await c.api('GET', '/billing'); return { text: b.subscription ? `Your company is on the ${b.subscription.name} plan, which is ${stateWords(b.subscription.status)}.` : 'Your company has no plan yet.' }; } },
  { id: 'interviews_left', about: 'interviews used and left this month', async tell(c) { const { used, monthly_quota: most } = (await c.api('GET', '/billing')).usage; return { text: most == null ? `Your company used ${plural(used, 'interview')} this month, and has no monthly limit.` : `Your company used ${used} of ${plural(most, 'interview')} this month, so ${Math.max(0, most - used)} ${most - used === 1 ? 'is' : 'are'} left.` }; } },
  { id: 'retention', about: 'how long data is kept', async tell(c) { const s = await c.api('GET', '/tenant-settings'); return { text: `Data is kept for ${plural(s.retention_days, 'day')}. You can change it under "Settings and team", "Privacy".` }; } },
  { id: 'credits', about: 'how many credits are left', async tell(c) { const { credits } = await c.api('GET', '/billing'); return { text: `Your company has ${plural(credits, 'credit')} left.` }; } },
  { id: 'invoices', about: 'the invoices, their amounts, and whether they are paid',
    async tell(c) {
      const all: any[] = (await c.api('GET', '/billing')).invoices, open = all.filter((x) => x.status === 'pending'), failed = all.filter((x) => x.status === 'failed'), sum = (l: any[]) => rupees(l.reduce((t, x) => t + Number(x.total_inr), 0));
      const state = (x: any) => ({ pending: 'not paid yet', paid: x.paid_at ? `paid on ${dateOf(x.paid_at, c.now)}` : 'paid', failed: 'the payment failed', refunded: 'refunded' } as Record<string, string>)[x.status] ?? stateWords(x.status);
      if (!all.length) return { text: 'Your company has no invoices yet.' };
      // Only the ones in the state that was asked for are listed, and the numbers are about all of them.
      const states = INVOICES.find(([re]) => re.test(c.typed ?? c.said ?? ''))?.[1], listed = states ? all.filter((x) => states.includes(x.status)) : all;
      const waits = open.length ? `${open.length} ${open.length === 1 ? 'is' : 'are'} not paid yet, ${sum(open)} in all.` : 'None is waiting to be paid.', broke = failed.length ? ` The payment of ${failed.length}, ${sum(failed)} in all, failed.` : '';
      return { text: `Your company has ${plural(all.length, 'invoice')}. ${waits}${broke}${states && !listed.length ? ' None is in the state that you ask for.' : ''}`, items: listed.slice(0, 8).map((x) => ({ title: x.invoice_number, detail: `${rupees(x.total_inr)}, ${state(x)}, from ${dateOf(x.issued_at, c.now)}` })) };
    } },
  { id: 'api_keys', about: 'the API keys by name, and when each was last used',
    async tell(c) {
      // No part of a key is shown, only what somebody named it.
      const all: any[] = await c.api('GET', '/ats/keys'), gone = all.filter((k) => k.revoked_at).length, on = all.length - gone;
      return { text: all.length ? `${plural(on, 'API key is', 'API keys are')} in use${gone ? `, and ${gone} ${gone === 1 ? 'was' : 'were'} revoked` : ''}.` : 'Your company has no API keys.', items: all.slice(0, 8).map((k) => ({ title: k.name, detail: [k.revoked_at ? `Revoked on ${dateOf(k.revoked_at, c.now)}` : 'In use', k.last_used_at ? `last used on ${when(k.last_used_at)}` : 'never used'].join(', ') })) };
    } },
  { id: 'webhooks', about: 'the webhooks, and whether deliveries failed',
    async tell(c) {
      const { webhooks: hooks, deliveries: sent } = await c.api('GET', '/ats/webhooks'), n = (s: string) => (sent as any[]).filter((d) => d.status === s).length, on = (hooks as any[]).filter((h) => h.is_active).length, state: Record<string, string> = { dead_letter: 'gave up', retrying: 'is being tried again' };
      if (!hooks.length) return { text: 'Your company has no webhooks.' };
      const last = sent.length === 1 ? 'the only delivery' : `the last ${sent.length} deliveries`;
      return {
        text: `Your company has ${plural(hooks.length, 'webhook')}, ${on === hooks.length ? 'switched on' : `${on} of them switched on`}. ${!sent.length ? 'Nothing was delivered yet.' : n('dead_letter') + n('retrying') ? `Of ${last}, ${n('dead_letter')} gave up and ${n('retrying')} ${n('retrying') === 1 ? 'is' : 'are'} being tried again.` : `None of ${last} failed.`}`,
        items: (sent as any[]).filter((d) => state[d.status]).slice(0, 8).map((d) => ({ title: sentence(stateWords(d.event_type.replaceAll('.', ' '))), detail: `${sentence(state[d.status])}, from ${when(d.created_at)}` })),
      };
    } },
];
const companyFacts: Tool = {
  name: 'company_facts', args: ['fact'], roles: ['org_admin'], reads: true, does: `Tell a fact about the company. fact is one of: ${listed(ABOUT_COMPANY)}.`,
  covers: () => new RegExp(`${LOOSE.source}|(?<!\\b(?:last|next|previous|past)\\s)\\b(?:this )?month\\b|\\b(?:pending|open|failed|closed|unpaid|paid|refunded)\\b`, 'i'), refuses: (role) => (role === 'org_admin' ? undefined : 'Only organization admins can see this about the company. Ask one of them.'),
  async run(c, a) { const fact = allowed(ABOUT_COMPANY, c, a) ?? cannot('/settings', 'Settings may show it.'); return { link: '/settings', ...await fact.tell(c, null, a) }; },
};

// ---- About oneself --------------------------------------------------------------------------------------------
const onClock = (t: string) => `${((Number(t.slice(0, 2)) + 11) % 12) + 1}${t.slice(2, 5)} ${Number(t.slice(0, 2)) < 12 ? 'am' : 'pm'}`;
const EXPERTS_ONLY = 'Only external experts have this.';
const ABOUT_ME: Fact<null>[] = [
  { id: 'me', about: 'your own name, role, email and organization', async tell(c) { const m = await c.api('GET', '/me'); return { text: `You are ${m.full_name}, ${labelOf(m.role)} at ${m.organization}. Your email is ${m.email}.${m.phone_e164 ? ` Your phone number is ${m.phone_e164}.` : ' No phone number is saved.'}`, link: '/profile' }; } },
  { id: 'free_times', about: 'the weekly times when you are free to interview', roles: INTERVIEWERS, refuses: 'Only people who interview have free times here.',
    async tell(c) {
      const rows = ((await c.api('GET', '/availability')) as any[]).filter((r) => r.is_active !== false).sort((x, y) => (x.day_of_week + 6) % 7 - (y.day_of_week + 6) % 7 || x.start_time.localeCompare(y.start_time)), link = ['internal_interviewer', 'external_expert'].includes(c.actor.role) ? { link: '/availability' } : {};
      return { ...link, text: rows.length ? `You are free every week: ${andList(rows.map((r) => `${sentence(DAYS[r.day_of_week])} from ${onClock(r.start_time)} to ${onClock(r.end_time)}`))}.` : 'You have no free times saved. Tell me when you are free, like "I am free on Saturday 10am to 1pm".' };
    } },
  { id: 'import', about: 'what came of your last import of a list', roles: HIRING, refuses: 'Recruiters and organization admins import lists of candidates.',
    async tell(c) {
      const b = await c.api('GET', '/candidates/import-csv/latest').catch((err) => { if (err?.code === 'INC_SYS_001') return null; throw err; });
      if (!b) return { text: 'You have not imported a list yet.', link: '/candidates' };
      return { text: `Your last import added ${plural(b.created_count, 'new candidate')}, found ${b.reused_count} that you had already and skipped ${b.skipped_count}, out of ${plural(b.total_rows, 'row')}.`, items: (b.rows as any[]).filter((r) => r.error).slice(0, 8).map((r) => ({ title: `Row ${r.row}`, detail: r.error })), link: '/candidates' };
    } },
  { id: 'approval', about: 'whether you are approved as an expert', roles: ['external_expert'], refuses: EXPERTS_ONLY,
    async tell(c) {
      const e = await c.api('GET', '/experts/me'), left = Object.entries(e.steps ?? {}).filter(([, done]) => !done).map(([k]) => ({ profile: 'your work', documents: 'your documents', bank: 'where to pay you', availability: 'your hours' })[k] ?? '').filter(Boolean);
      return { text: ({ approved: 'You are approved, so you can take interviews.', in_review: 'You are not approved yet. Your details are being checked.', rejected: 'You were not approved. Check your details and send them again.' } as Record<string, string>)[e.approval_status] ?? `You are not approved yet, because you have not sent your details.${left.length ? ` Still missing: ${andList(left)}.` : ''}`, link: '/onboarding' };
    } },
  { id: 'payments', about: 'what you earned as an expert, paid and on the way', roles: ['external_expert'], refuses: EXPERTS_ONLY,
    async tell(c) { const { totals: t } = await c.api('GET', '/experts/me/payouts'); return { text: `You have been paid ${rupees(t.paid)}, and ${rupees(t.processing)} is on the way, for ${plural(t.interviews, 'interview')}.`, link: '/earnings' }; } },
];
const myFacts: Tool = {
  name: 'my_facts', args: ['fact'], roles: [...INTERVIEWERS, 'ai_operator'], reads: true, does: `Tell the person a fact about themselves. fact is one of: ${listed(ABOUT_ME)}.`, covers: () => LOOSE, refuses: (role, a) => refusal(ABOUT_ME, role, a),
  async run(c, a) { return (allowed(ABOUT_ME, c, { fact: a.fact ?? 'me' }) ?? cannot('/profile', 'Your profile may show it.')).tell(c, null, a); },
};

export const FACTS: Tool[] = [candidateFacts, jobFacts, interviewFacts, teamFacts, companyFacts, myFacts];
export { backgroundOf, personItem };
