// Rule-based reading of job descriptions and resumes. No AI involved: it looks for known skill names.
export const SKILLS: Record<string, { category: string; aliases: string[] }> = {
  'JavaScript': { category: 'Languages', aliases: ['js', 'es6'] }, 'TypeScript': { category: 'Languages', aliases: ['ts'] },
  'Python': { category: 'Languages', aliases: [] }, 'Java': { category: 'Languages', aliases: [] }, 'Go': { category: 'Languages', aliases: ['golang'] },
  'C#': { category: 'Languages', aliases: ['.net', 'dotnet'] }, 'SQL': { category: 'Data', aliases: [] }, 'PHP': { category: 'Languages', aliases: [] },
  'React': { category: 'Frontend', aliases: ['reactjs', 'react.js'] }, 'Next.js': { category: 'Frontend', aliases: ['nextjs'] },
  'Angular': { category: 'Frontend', aliases: [] }, 'Vue': { category: 'Frontend', aliases: ['vuejs', 'vue.js'] }, 'CSS': { category: 'Frontend', aliases: ['tailwind', 'sass'] },
  'Node.js': { category: 'Backend', aliases: ['nodejs', 'node'] }, 'Spring Boot': { category: 'Backend', aliases: ['spring'] }, 'Django': { category: 'Backend', aliases: [] },
  'REST APIs': { category: 'Backend', aliases: ['rest api', 'restful', 'rest'] }, 'GraphQL': { category: 'Backend', aliases: [] }, 'Microservices': { category: 'Backend', aliases: ['micro-services'] },
  'PostgreSQL': { category: 'Data', aliases: ['postgres'] }, 'MySQL': { category: 'Data', aliases: [] }, 'MongoDB': { category: 'Data', aliases: ['mongo'] },
  'DynamoDB': { category: 'Data', aliases: [] }, 'Redis': { category: 'Data', aliases: [] }, 'Kafka': { category: 'Data', aliases: [] },
  'AWS': { category: 'Cloud', aliases: ['amazon web services', 'aws lambda'] }, 'Azure': { category: 'Cloud', aliases: [] }, 'GCP': { category: 'Cloud', aliases: ['google cloud'] },
  'Docker': { category: 'Cloud', aliases: [] }, 'Kubernetes': { category: 'Cloud', aliases: ['k8s'] }, 'Terraform': { category: 'Cloud', aliases: [] }, 'CI/CD': { category: 'Cloud', aliases: ['jenkins', 'github actions'] },
  'Machine Learning': { category: 'Data', aliases: ['ml'] }, 'Pandas': { category: 'Data', aliases: [] }, 'Spark': { category: 'Data', aliases: ['pyspark'] },
  'Excel': { category: 'Analytics', aliases: [] }, 'Looker': { category: 'Analytics', aliases: [] }, 'Tableau': { category: 'Analytics', aliases: [] }, 'Power BI': { category: 'Analytics', aliases: ['powerbi'] },
  'Funnel Analysis': { category: 'Analytics', aliases: ['funnel analytics', 'funnels', 'conversion funnels'] }, 'A/B Testing': { category: 'Analytics', aliases: ['experimentation', 'ab testing'] },
  'Figma': { category: 'Design', aliases: [] }, 'Design Systems': { category: 'Design', aliases: ['design system'] }, 'User Research': { category: 'Design', aliases: ['ux research'] },
  'Prototyping': { category: 'Design', aliases: ['prototypes'] }, 'Accessibility': { category: 'Design', aliases: ['wcag', 'a11y', 'accessible'] }, 'Product Design': { category: 'Design', aliases: [] },
  'Selenium': { category: 'Testing', aliases: [] }, 'Playwright': { category: 'Testing', aliases: [] }, 'Test Automation': { category: 'Testing', aliases: ['automation testing'] },
  'Project Management': { category: 'Delivery', aliases: ['program management'] }, 'Agile': { category: 'Delivery', aliases: ['scrum'] }, 'Security': { category: 'Engineering', aliases: ['owasp'] },
  'System Design': { category: 'Engineering', aliases: ['architecture'] }, 'Stakeholder Management': { category: 'Delivery', aliases: ['stakeholder'] },
};
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const PATTERNS = Object.entries(SKILLS).map(([name, s]) =>
  [name, new RegExp(`(?<![\\w.+#])(?:${[name, ...s.aliases].map(esc).join('|')})(?![\\w+#])`, name === 'Go' ? '' : 'i')] as const);

export const findSkills = (text: string) => PATTERNS.filter(([, re]) => re.test(text)).map(([name]) => name);

export function normalizeSkill(s: string) {
  const low = s.trim().toLowerCase();
  return Object.entries(SKILLS).find(([n, v]) => n.toLowerCase() === low || v.aliases.includes(low))?.[0] ?? s.trim();
}

const CITIES = ['Bengaluru', 'Bangalore', 'Hyderabad', 'Mumbai', 'Pune', 'Chennai', 'Delhi', 'Gurugram', 'Gurgaon', 'Noida', 'Kolkata', 'Ahmedabad', 'Kochi', 'Jaipur', 'Visakhapatnam', 'Vijayawada', 'Coimbatore', 'Indore'];

export function experienceIn(text: string): { min: number | null; max: number | null } {
  const r = text.match(/(\d{1,2}(?:\.\d)?)\s*(?:-|–|to)\s*(\d{1,2}(?:\.\d)?)\s*\+?\s*(?:years|yrs)/i);
  if (r) return { min: Number(r[1]), max: Number(r[2]) };
  const one = text.match(/(\d{1,2}(?:\.\d)?)\s*\+?\s*(?:years|yrs|yr)\b/i);
  return { min: one ? Number(one[1]) : null, max: null };
}

export function readJobDescription(text: string) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const titled = text.match(/(?:job title|role|position)\s*[:\-–]\s*(.+)/i)?.[1]?.trim();
  const split = text.search(/(?:nice to have|good to have|preferred|bonus|plus points)/i);
  const must = findSkills(split > 0 ? text.slice(0, split) : text);
  const nice = split > 0 ? findSkills(text.slice(split)).filter((s) => !must.includes(s)) : [];
  const exp = experienceIn(text);
  const pay = text.match(/(\d{1,3}(?:\.\d+)?)\s*(?:-|–|to)\s*(\d{1,3}(?:\.\d+)?)\s*(?:lpa|lakhs?)/i);
  return {
    title: titled ?? (lines[0] && lines[0].length <= 70 ? lines[0] : ''),
    must_have_skills: must, nice_to_have_skills: nice, experience_min_yrs: exp.min, experience_max_yrs: exp.max,
    location: CITIES.find((c) => new RegExp(`\\b${c}\\b`, 'i').test(text)) ?? null,
    work_mode: /\bhybrid\b/i.test(text) ? 'hybrid' : /\bremote\b/i.test(text) ? 'remote' : /\bon-?site\b|in office/i.test(text) ? 'onsite' : null,
    ctc_min_inr: pay ? Number(pay[1]) * 100_000 : null, ctc_max_inr: pay ? Number(pay[2]) * 100_000 : null,
  };
}

/** 70 points for must-have skills, 15 for nice-to-have, 15 for experience. Always comes with its reasons. */
export function matchScore(job: any, cand: { skills: string[]; years: number | null }) {
  const have = new Set(cand.skills.map((s) => normalizeSkill(s).toLowerCase()));
  const must: string[] = job.must_have_skills ?? [], nice: string[] = job.nice_to_have_skills ?? [];
  if ((!must.length && !nice.length) || !cand.skills.length) return { score: null, why: 'Add job skills and a resume to get a match score.' };
  const hit = (xs: string[]) => xs.filter((s) => have.has(s.toLowerCase()));
  const missing = must.filter((s) => !have.has(s.toLowerCase()));
  const min = job.experience_min_yrs;
  const exp = min == null || min === 0 ? 1 : cand.years == null ? 0.5 : Math.min(1, cand.years / min);
  const score = Math.round(70 * (must.length ? hit(must).length / must.length : 1) + 15 * (nice.length ? hit(nice).length / nice.length : 1) + 15 * exp);
  const why = [
    must.length ? `Has ${hit(must).length} of ${must.length} must-have skills${missing.length ? ` (missing ${missing.join(', ')})` : ''}` : '',
    nice.length ? `${hit(nice).length} of ${nice.length} nice-to-have` : '',
    min ? (cand.years == null ? 'experience not known' : `${cand.years} years against ${min} asked`) : '',
  ].filter(Boolean).join('; ') + '.';
  return { score, why };
}
