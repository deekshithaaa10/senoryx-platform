import { experienceIn, findSkills, matchScore, readJobDescription } from '../../packages/server-kit/matching.ts';

// Example answers for the AI tasks other modules use, so those screens can be built and tested without an AI account.
// Each one has the same shape as a real model's answer (the output schema of the prompt with the same name), and the
// same input always gives the same answer.

type Values = Record<string, string>;
const list = (s = '') => s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
const years = (n: number | null | undefined) => n == null ? '' : ` with ${n} year${n === 1 ? '' : 's'} of experience`;
const rubric = (full: string) => `0: No real example.\n50: A real example with gaps in the reasoning.\n100: ${full}`;

const about = [
  (s: string) => ({
    question_text: `Tell me about the hardest problem you solved with ${s}. What did you try first, and why?`,
    sample_answer: `Describes one real problem, the options that were weighed, and why one was chosen. Explains what ${s} made easy and what it made hard. Ends with a result that was measured.`,
    scoring_rubric: rubric('A specific problem, clear trade-offs and a measured result.'),
  }),
  (s: string) => ({
    question_text: `How do you check that work you did with ${s} is correct before others depend on it?`,
    sample_answer: `Names the checks that matter most and when they run. Talks about failure cases as well as the normal path, and how a mistake would be noticed after release.`,
    scoring_rubric: rubric('Covers failure cases, and how a mistake is caught after release.'),
  }),
  (s: string) => ({
    question_text: `A teammate new to ${s} has made something that works but is hard to change. What do you do?`,
    sample_answer: `Starts by understanding why it was built that way. Suggests one or two small changes with reasons, and leaves the teammate able to do the next one alone.`,
    scoring_rubric: rubric('Respectful, concrete advice that the teammate can use again.'),
  }),
];

const answers: Record<string, (v: Values) => unknown> = {
  jd_parse: (v) => readJobDescription(v.jd_text ?? ''),

  // Only the layout changes, so no requirement can be added or lost.
  jd_enhance(v) {
    const lines = (v.jd_text ?? '').split(/\r?\n|(?<=[.!?])\s+(?=[A-Z])/).map((l) => l.replace(/^[\s\-*•]+/, '').trim()).filter(Boolean);
    const skills = list(v.skills);
    return { description: [v.job_title || 'The role', '', 'About the job', ...lines.map((l) => `- ${l}`), ...(skills.length ? ['', 'Skills', ...skills.map((s) => `- ${s}`)] : [])].join('\n').slice(0, 30_000) };
  },

  question_gen(v) {
    const found = list(v.skills).length ? list(v.skills) : findSkills(v.jd_text ?? ''), topics = found.length ? found : [v.job_title || 'this work'];
    const wanted = Math.min(10, Math.max(3, Math.round((Number(v.round_minutes) || 30) / 8)));
    const questions = Array.from({ length: wanted - 1 }, (_, i) => ({ question_type: 'technical', ...about[Math.floor(i / topics.length) % about.length](topics[i % topics.length]) }));
    const min = experienceIn(v.jd_text ?? '').min ?? 0, pass = min >= 6 ? 75 : min >= 3 ? 70 : 60;
    return {
      questions: [...questions, {
        question_type: 'behavioral', question_text: 'Tell me about a time you disagreed with a decision at work. What happened?',
        sample_answer: 'Explains both sides fairly, says how the concern was raised, and what was agreed. Shows the working relationship survived it.', scoring_rubric: rubric('Fair to the other side, and raised early with the right person.'),
      }],
      suggested_passing_score: pass, suggested_passing_reason: min ? `The job asks for ${min} or more years of experience.` : 'The job does not ask for long experience.',
    };
  },

  // Leaves out the name and contact details, as the real prompt asks.
  resume_parse(v) {
    const text = v.resume_text ?? '', skills = findSkills(text), total = experienceIn(text).min;
    return {
      summary: `${skills.length ? `Works with ${skills.slice(0, 5).join(', ')}` : 'Work history on file'}${years(total)}.`, skills, total_experience_yrs: total,
      current_location: readJobDescription(text).location, work_history: total == null ? [] : [{ title: 'Most recent role', company: null, years: total, about: skills.length ? `Used ${skills.slice(0, 5).join(', ')}.` : 'No details given.' }],
    };
  },

  match_score(v) {
    let p: any = {};
    try { p = JSON.parse(v.profile ?? '{}') ?? {}; } catch { p = { skills: findSkills(v.profile ?? ''), total_experience_yrs: experienceIn(v.profile ?? '').min }; }
    const job = { must_have_skills: list(v.must_have_skills), nice_to_have_skills: list(v.nice_to_have_skills), experience_min_yrs: experienceIn(v.jd_text ?? '').min };
    const m = matchScore(job, { skills: Array.isArray(p.skills) ? p.skills.map(String) : [], years: p.total_experience_yrs ?? null });
    return { score: m.score ?? 0, reason: m.score == null ? 'The job or the profile lists no skills to compare.' : m.why.slice(0, 500) };
  },

  feedback_draft(v) {
    const said = (v.transcript ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean), quote = (said.find((l) => /candidate/i.test(l)) ?? said[0] ?? 'No transcript was given.').slice(0, 160);
    return {
      overall_score: 72, recommendation: 'hold',
      strengths: 'Example draft. Answers were structured, and choices were explained with a reason.', areas_to_develop: 'Example draft. Could say more about what happened after release, with numbers.',
      ratings: [
        { criterion_name: 'Depth of knowledge', category: 'technical', rating_score: 74, evidence_note: quote },
        { criterion_name: 'Clear explanations', category: 'communication', rating_score: 70, evidence_note: quote },
      ],
    };
  },
};

/** The example answer for a task as JSON text, or nothing if there is none. */
export const exampleAnswer = (task: string, values: Values) => answers[task] && JSON.stringify(answers[task](values));
export const EXAMPLE_TASKS = Object.keys(answers);
