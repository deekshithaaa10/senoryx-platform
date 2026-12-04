import { withSystem, withTenant, type Tx } from '../../packages/server-kit/db.ts';
import { experienceIn, findSkills, matchScore, SKILLS } from '../../packages/server-kit/matching.ts';
import { alert, queueTask } from '../../packages/server-kit/records.ts';
import { refreshScoreboard } from '../../packages/server-kit/scoreboard.ts';
import { setUpTenant } from '../core-node/identity-tenant-service.ts';
import { sendInvite } from '../core-node/interviews-room-service.ts';

/** Adds platform defaults everywhere, and made-up sample companies on your own machine only. */
export async function seed({ demo }: { demo: boolean }) {
  await withSystem(async (tx) => {
    if (!(await tx.one('SELECT 1 AS x FROM notification_templates LIMIT 1'))) await defaults(tx);
  });
  const fresh = await withSystem((tx) => tx.one('SELECT 1 AS x FROM organizations LIMIT 1'));
  if (demo && !fresh) await sampleData();
}

async function defaults(tx: Tx) {
  const invite = '{{intro}} {{job}} at {{organization}}, {{time}}. Join here: {{link}}';
  const remind = 'Reminder: your {{job}} interview with {{organization}} is at {{time}}. Use the link we sent you to join.';
  for (const [trigger, channel, subject, text] of [
    ['candidate_invite', 'email', 'Your interview for {{job}} at {{organization}}', 'Hi {{name}},\n\n{{intro}}\n\nRole: {{job}}\nCompany: {{organization}}\nTime: {{time}}\n\nJoin, or ask for a different time, using your private link:\n{{link}}\n\nThe link is only for you. We will ask for a code sent to this email address when you open it.'],
    ['candidate_invite', 'sms', null, invite], ['candidate_invite', 'whatsapp', null, invite],
    ['reminder_1h', 'email', 'Your interview is in one hour', 'Hi {{name}},\n\nYour interview for {{job}} at {{organization}} starts at {{time}}.\n\nUse the private link from your invitation to join. Try your camera and microphone a few minutes early.'],
    ['reminder_1h', 'sms', null, remind], ['reminder_1h', 'whatsapp', null, remind],
  ]) await tx.q('INSERT INTO notification_templates (trigger_event, channel, subject_template, body_template) VALUES ($1,$2,$3,$4)', [trigger, channel, subject, text]);

  for (const [code, name, price, credits] of [['launch', 'Launch', 24999, 100], ['growth', 'Growth', 59999, 300], ['enterprise', 'Enterprise', 149999, 1000]]) {
    await tx.q('INSERT INTO plans (code, name, monthly_price_inr, included_credits) VALUES ($1,$2,$3,$4)', [code, name, price, credits]);
  }
  for (const [name, s] of Object.entries(SKILLS)) {
    const row = (await tx.one('INSERT INTO skills_taxonomy (canonical_name, category) VALUES ($1,$2) RETURNING id', [name, s.category]))!;
    for (const a of s.aliases) await tx.q('INSERT INTO skill_aliases (alias, skill_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [a, row.id]);
  }
  const bank: [string, string, string[], string, string][] = [
    ['system_design', 'hard', ['AWS', 'Security', 'REST APIs'], 'How would you keep each customer\'s data separate in a shared API?', 'Covers identifying the customer from the signed-in session, not from the request; enforcing it in the database as well as the code; separate storage paths; and tests that try to read across customers.'],
    ['technical', 'medium', ['Node.js', 'Microservices'], 'Walk me through a slow service you made faster in production.', 'Explains how it was measured, how the cause was found, what was changed, and the numbers before and after.'],
    ['technical', 'medium', ['React', 'TypeScript'], 'A React page re-renders too often and feels slow. How do you find out why and fix it?', 'Uses the profiler before guessing. Talks about where state lives, stable props and list size. Adds memoization only where it was measured to help.'],
    ['technical', 'medium', ['PostgreSQL', 'SQL'], 'A query that was fast last month is now slow. What do you check?', 'Reads the query plan, then checks table growth, missing or unused indexes, stale statistics and locks. Does not start by adding indexes blindly.'],
    ['technical', 'hard', ['AWS', 'CI/CD', 'Docker'], 'How do you release a change that also needs a database change, without downtime?', 'Adds before removing, deploys code that works with both shapes, backfills in batches, and has a way to roll back at each step.'],
    ['behavioral', 'medium', ['Product Design', 'Figma'], 'Tell me about a complicated workflow you made simpler.', 'Starts with the people using it and how the problem was found. Shows what was removed, not just rearranged, and how the result was measured.'],
    ['technical', 'medium', ['Design Systems', 'Accessibility'], 'How do you make sure a component works for someone using only a keyboard or a screen reader?', 'Mentions native elements first, focus order and visible focus, names and roles, contrast, and testing with real assistive technology.'],
    ['technical', 'medium', ['User Research', 'Prototyping'], 'You have one week before a build starts. How do you test a risky design idea?', 'Names the riskiest assumption, builds the smallest prototype that tests it, talks to about five suitable people, and says what result would change the plan.'],
    ['technical', 'medium', ['SQL', 'Funnel Analysis'], 'How do you check your data before sharing a funnel report with leadership?', 'Checks duplicates, time zones, missing values and definitions, and reconciles totals with the source system.'],
    ['technical', 'medium', ['A/B Testing', 'Python'], 'An experiment shows a 3% lift. How do you decide whether to ship it?', 'Asks about sample size, how long it ran, whether the test was stopped early, side effects on other numbers, and whether 3% is worth the cost.'],
    ['technical', 'easy', ['Looker', 'Tableau', 'Power BI'], 'What makes a dashboard useful instead of ignored?', 'Built around a decision someone makes regularly, few numbers with clear definitions, and an owner who keeps it correct.'],
    ['behavioral', 'easy', ['Agile', 'Stakeholder Management', 'Project Management'], 'Tell me about a time you had to say no to a request.', 'Explains the trade-off clearly, offers an alternative, and shows the relationship survived it.'],
    ['technical', 'medium', ['Test Automation', 'Playwright', 'Selenium'], 'Some automated tests fail at random. What do you do?', 'Treats it as a bug, not noise. Looks for timing, shared data and order dependence, quarantines with an owner and a date, and fixes the cause.'],
    ['system_design', 'hard', ['Kafka', 'Microservices', 'System Design'], 'How do you make sure a message is not processed twice?', 'Accepts that delivery can repeat, gives each message an identity, and makes the handler safe to run again.'],
  ];
  for (const [type, difficulty, tags, q, a] of bank) await tx.q(`INSERT INTO question_bank (scope, question_type, difficulty, skill_tags, question_text, sample_answer) VALUES ('platform_standard',$1,$2,$3,$4,$5)`, [type, difficulty, tags, q, a]);
}

const DAY = 86_400_000;
const istDay = (offset: number) => new Date(Date.now() + 5.5 * 3600_000 + offset * DAY).toISOString().slice(0, 10);
const at = (offset: number, time: string) => new Date(`${istDay(offset)}T${time}:00+05:30`);
const workday = (offset: number) => { let d = offset; while ([0, 6].includes(new Date(istDay(d) + 'T00:00Z').getUTCDay())) d += offset < 0 ? -1 : 1; return d; };

async function sampleData() {
  const { north, meridian, people } = await withSystem(async (tx) => {
    const org = async (name: string, slug: string, industry: string, quota: number) => {
      const o = (await tx.one('INSERT INTO organizations (name, slug, industry, monthly_quota, created_at) VALUES ($1,$2,$3,$4, NOW() - INTERVAL \'60 days\') RETURNING id', [name, slug, industry, quota]))!.id as string;
      await setUpTenant(tx, o);
      return o;
    };
    const north = await org('Northstar Tech India', 'northstar', 'Software', 500);
    const meridian = await org('Meridian FinServe', 'meridian', 'Financial services', 300);
    const people: Record<string, string> = {};
    const person = async (name: string, email: string, org?: string, role?: string) => {
      const u = (await tx.one('INSERT INTO users (email, full_name, is_platform_admin) VALUES ($1,$2,$3) RETURNING id', [email, name, !org]))!.id as string;
      if (org) await tx.q('INSERT INTO organization_memberships (tenant_id, user_id, role, accepted_at) VALUES ($1,$2,$3,NOW())', [org, u, role]);
      people[name.split(' ')[0].toLowerCase()] = u;
      return u;
    };
    await person('Isha Rao', 'isha@northstar.example', north, 'org_admin');
    await person('Jordan Lee', 'jordan@northstar.example', north, 'recruiter');
    await person('Priya Shah', 'priya@northstar.example', north, 'recruiter');
    await person('Avery Brooks', 'avery@northstar.example', north, 'internal_interviewer');
    await person('Nikhil Menon', 'nikhil@northstar.example', north, 'internal_interviewer');
    await person('Alex Morgan', 'alex@experts.example', north, 'external_expert');
    await person('Zoya Khan', 'zoya@experts.example', north, 'external_expert');
    await person('Morgan Hale', 'morgan@platform.example');
    await person('Farah Khan', 'farah@meridian.example', meridian, 'org_admin');
    await person('Dev Patel', 'dev@meridian.example', meridian, 'recruiter');
    for (const [o, plan, credits] of [[north, 'growth', 300], [meridian, 'launch', 100]] as const) {
      await tx.q(`INSERT INTO subscriptions (tenant_id, plan_id, current_period_start, current_period_end) SELECT $1, id, date_trunc('month', NOW()), date_trunc('month', NOW()) + INTERVAL '1 month' FROM plans WHERE code = $2`, [o, plan]);
      await tx.q(`INSERT INTO credit_ledger (tenant_id, credit_type, delta_credits, reason) VALUES ($1,'general',$2,'Plan credits for this month')`, [o, credits]);
    }
    await tx.q(`INSERT INTO expert_profiles (user_id, headline, years_experience, primary_skills, approval_status, onboarding_step) VALUES ($1,'Principal engineer, distributed systems',14,'{"System Design","AWS","Node.js"}','approved',5)`, [people.alex]);
    await tx.q(`INSERT INTO expert_profiles (user_id, approval_status) VALUES ($1,'draft')`, [people.zoya]);
    for (const [n, status, days] of [['EXP-2611-A10482', 'paid', 21], ['EXP-2611-A10517', 'processing', 9]] as const) await tx.q(`INSERT INTO expert_payouts (expert_id, invoice_number, amount_inr, tds_inr, net_payable_inr, status, created_at, paid_at) SELECT id, $2, 2400, 240, 2160, $3, $4, CASE WHEN $3 = 'paid' THEN NOW() - INTERVAL '10 days' END FROM expert_profiles WHERE user_id = $1`, [people.alex, n, status, new Date(Date.now() - days * DAY)]);
    for (const [u, windows] of [['avery', [[1, '10:00', '13:00'], [2, '10:00', '17:00'], [3, '14:00', '17:00'], [4, '10:00', '16:00'], [5, '11:00', '17:00']]], ['nikhil', [[1, '14:00', '18:00'], [3, '10:00', '13:00'], [4, '14:00', '18:00']]], ['zoya', [[6, '10:00', '13:00']]], ['alex', [[2, '18:00', '21:00'], [6, '10:00', '14:00']]]] as const) {
      for (const [d, s, e] of windows) await tx.q('INSERT INTO availability_windows (tenant_id, user_id, day_of_week, start_time, end_time) VALUES ($1,$2,$3,$4,$5)', [north, people[u], d, s, e]);
    }
    return { north, meridian, people };
  });

  await withTenant(north, async (tx) => {
    const say = (type: string, id: string, action: string, summary: string, who: [string, string, string | null], when: Date) => tx.q(
      'INSERT INTO entity_audit_logs (tenant_id, entity_type, entity_id, action, summary_text, actor_name, actor_role, actor_user_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [north, type, id, action, summary, who[0], who[1], who[2], when]);
    const jordan: [string, string, string] = ['Jordan Lee', 'Recruiter', people.jordan], avery: [string, string, string] = ['Avery Brooks', 'Interviewer', people.avery], isha: [string, string, string] = ['Isha Rao', 'Organization admin', people.isha];

    const job = async (f: Record<string, any>, rounds: [string, string, number, string][], daysAgo: number): Promise<any> => {
      const keys = Object.keys(f);
      const j = (await tx.one(`INSERT INTO jobs (tenant_id, created_by, created_at, ${keys.join(',')}) VALUES ($1,$2,$3,${keys.map((_, i) => `$${i + 4}`).join(',')}) RETURNING *`, [north, people.jordan, new Date(Date.now() - daysAgo * DAY), ...Object.values(f)]))!;
      await tx.q('INSERT INTO job_scoreboard_configs (job_id, tenant_id, min_pass_score) VALUES ($1,$2,$3)', [j.id, north, j.benchmark_score]);
      const rs: any[] = [];
      for (const [i, [title, mode, minutes, kit]] of rounds.entries()) {
        const r = (await tx.one('INSERT INTO job_rounds (tenant_id, job_id, round_order, title, interview_mode, duration_minutes, kit_status, interviewer_pool) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *', [north, j.id, i + 1, title, mode, minutes, kit, 'either']))!;
        rs.push(r);
        if (mode !== 'human_video') continue;
        const bank = await tx.q('SELECT * FROM question_bank WHERE skill_tags && $1::text[] ORDER BY question_type, question_text LIMIT 3 OFFSET $2', [j.must_have_skills, i > 1 ? 2 : 0]);
        for (const [n, q] of bank.entries()) await tx.q(`INSERT INTO job_round_questions (tenant_id, job_id, round_id, source_bank_id, question_order, question_type, source_origin, question_text, sample_answer) VALUES ($1,$2,$3,$4,$5,$6,'question_bank',$7,$8)`, [north, j.id, r.id, q.id, n + 1, q.question_type, q.question_text, q.sample_answer]);
      }
      await say('job', j.id, 'created', `Created the job ${j.title}`, jordan, j.created_at);
      return { ...j, rounds: rs };
    };
    const eng = await job({
      title: 'Senior Full-Stack Engineer', department: 'Engineering', location: 'Bengaluru', work_mode: 'hybrid', experience_min_yrs: 5, experience_max_yrs: 9, ctc_min_inr: 2800000, ctc_max_inr: 4200000, positions_target: 2, benchmark_score: 75, urgency: 'urgent', target_fill_date: istDay(35),
      jd_raw_text: 'You will build the APIs and web app that hiring teams use every day.\n\nWhat you will do\n- Design and build services in Node.js and TypeScript on AWS\n- Build fast, accessible screens in React\n- Own your work from design to production, including monitoring\n\nWhat we look for\n- 5 to 9 years building web products\n- Strong Node.js, TypeScript, React and PostgreSQL\n- Hands-on experience with AWS\n\nNice to have\n- Docker, CI/CD, experience with multi-customer systems',
      must_have_skills: ['Node.js', 'TypeScript', 'React', 'PostgreSQL', 'AWS'], nice_to_have_skills: ['Docker', 'CI/CD'],
    }, [['First conversation', 'ai_voice', 20, 'draft'], ['Technical interview', 'human_video', 60, 'approved'], ['System design', 'human_video', 60, 'approved']], 24);
    const design = await job({
      title: 'Product Designer', department: 'Design', location: 'Bengaluru', work_mode: 'remote', experience_min_yrs: 4, experience_max_yrs: 8, ctc_min_inr: 2000000, ctc_max_inr: 3200000, positions_target: 1, benchmark_score: 78, target_fill_date: istDay(28),
      jd_raw_text: 'Design simple, accessible hiring tools for recruiters, interviewers and candidates.\n\nWhat you will do\n- Lead design for scheduling, interview rooms and reports\n- Run user research and turn it into decisions\n- Grow our design system\n\nWhat we look for\n- 4 to 8 years in product design\n- Figma, design systems, user research and accessibility\n\nNice to have\n- Prototyping in code',
      must_have_skills: ['Product Design', 'Figma', 'Design Systems', 'User Research'], nice_to_have_skills: ['Accessibility', 'Prototyping'],
    }, [['Portfolio review', 'human_video', 45, 'approved'], ['Team interview', 'human_video', 45, 'in_review']], 18);
    const data = await job({
      title: 'Data Analyst', department: 'Analytics', location: 'Hyderabad', work_mode: 'onsite', experience_min_yrs: 2, experience_max_yrs: 5, ctc_min_inr: 1000000, ctc_max_inr: 1800000, positions_target: 2, benchmark_score: 70,
      jd_raw_text: 'Help us understand how hiring works for our customers and where it gets stuck.\n\nWhat we look for\n- 2 to 5 years in analytics\n- Strong SQL and Python\n- Funnel analysis and a dashboard tool such as Looker\n\nNice to have\n- A/B testing',
      must_have_skills: ['SQL', 'Python', 'Funnel Analysis', 'Looker'], nice_to_have_skills: ['A/B Testing'],
    }, [['Analytics interview', 'human_video', 45, 'approved']], 15);
    await job({ title: 'QA Automation Engineer', department: 'Engineering', location: 'Pune', work_mode: 'hybrid', experience_min_yrs: 3, experience_max_yrs: 6, positions_target: 1, benchmark_score: 72, status: 'draft', jd_raw_text: 'Own automated testing for our web app and APIs, using Playwright and TypeScript in our CI/CD pipeline.', must_have_skills: ['Test Automation', 'Playwright', 'TypeScript'], nice_to_have_skills: ['CI/CD'] }, [['Technical interview', 'human_video', 45, 'draft']], 2);

    const cands: Record<string, any> = {};
    const person = async (name: string, email: string, phone: string | null, city: string, about: string, j: any, stage: string, daysAgo: number) => {
      const created = new Date(Date.now() - daysAgo * DAY), skills = findSkills(about), years = experienceIn(about).min;
      const p = (await tx.one('INSERT INTO candidates (tenant_id, full_name, email, phone_e164, current_location, total_experience_yrs, resume_summary, parsed_profile_json, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *', [north, name, email, phone, city, years, about, JSON.stringify({ skills }), people.jordan, created]))!;
      const m = matchScore(j, { skills, years });
      p.app = (await tx.one('INSERT INTO applications (tenant_id, job_id, candidate_id, stage, ai_match_score, ai_match_rationale, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$7) RETURNING id', [north, j.id, p.id, stage, m.score, m.why, created]))!.id;
      p.job = j;
      await say('candidate', p.id, 'created', `Added ${name} to ${j.title}`, jordan, created);
      return (cands[name.split(' ')[0].toLowerCase()] = p);
    };
    await person('Maya Chen', 'maya.chen@mail.example', '+919800000101', 'Bengaluru', '6 years in product design for business software. Figma, design systems, user research and accessibility.', design, 'interview', 12);
    await person('Aarav Kulkarni', 'aarav.k@mail.example', '+919800000102', 'Hyderabad', '7 years with Node.js, TypeScript, AWS and PostgreSQL. Some React. Runs services in Docker.', eng, 'interview', 14);
    await person('Anika Shah', 'anika.shah@mail.example', '+919800000103', 'Pune', '4 years in analytics. SQL, Python, Looker and funnel analysis for a marketplace.', data, 'reviewed', 13);
    await person('Rohan Verma', 'rohan.bounce@mail.example', '+919800000104', 'Mumbai', '5 years building with React, Next.js, TypeScript, Node.js and AWS.', eng, 'interview', 9);
    await person('Priyanka Nair', 'priyanka.nair@mail.example', null, 'Chennai', '5 years in user research and product design for B2B tools. Figma and prototyping.', design, 'shortlisted', 8);
    await person('Kabir Mehta', 'kabir.m@mail.example', '+919800000106', 'Delhi', '3 years in BI reporting with SQL, Excel and Power BI. Ran A/B testing for growth teams.', data, 'applied', 5);
    await person('Sneha Reddy', 'sneha.reddy@mail.example', '+919800000107', 'Bengaluru', '8 years full stack. React, TypeScript, Node.js, PostgreSQL, AWS, Docker and CI/CD.', eng, 'reviewed', 16);
    await person('Vikram Rao', 'vikram.rao@mail.example', null, 'Bengaluru', '9 years with Java, Spring Boot and Kafka. Moving to Node.js and AWS.', eng, 'screening', 6);
    await person('Neha Gupta', 'neha.gupta@mail.example', '+919800000109', 'Noida', '3 years as a data analyst. SQL, Python and Tableau.', data, 'shortlisted', 4);
    await person('Arjun Pillai', 'arjun.pillai@mail.example', null, 'Kochi', '2 years with React and JavaScript. Looking for a senior role.', eng, 'rejected', 11);
    await person('Divya Iyer', 'divya.iyer@mail.example', '+919800000111', 'Chennai', '6 years in Python, SQL, funnel analysis, Looker and A/B testing.', data, 'offer', 15);
    await person('Sameer Joshi', 'sameer.joshi@mail.example', null, 'Pune', '5 years with Node.js, TypeScript, MongoDB and AWS.', eng, 'applied', 1);

    const interview = async (c: any, round: any, who: string, start: Date, f: { done?: boolean } = {}) => {
      const end = new Date(start.getTime() + round.duration_minutes * 60_000);
      const iv = (await tx.one(
        `INSERT INTO interviews (tenant_id, application_id, job_id, round_id, candidate_id, interviewer_user_id, interview_mode, scheduled_start_at, scheduled_end_at, provider_room_id, status, actual_started_at, actual_ended_at, duration_seconds, ended_by_role, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,'human_video',$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
        [north, c.app, c.job.id, round.id, c.id, people[who], start, end, `room-${c.id}`, f.done ? 'completed' : 'scheduled', f.done ? start : null, f.done ? new Date(end.getTime() - 8 * 60_000) : null, f.done ? (round.duration_minutes - 8) * 60 : null, f.done ? 'host' : null, people.jordan]))!;
      await tx.q('INSERT INTO interview_assignments (tenant_id, interview_id, interviewer_user_id, status, responded_at) VALUES ($1,$2,$3,$4,$5)', [north, iv.id, people[who], f.done ? 'accepted' : 'pending', f.done ? start : null]);
      await tx.q(`INSERT INTO interview_participants (tenant_id, interview_id, participant_type, user_id, room_role, can_end_for_all) VALUES ($1,$2,'interviewer',$3,'host',TRUE)`, [north, iv.id, people[who]]);
      await tx.q(`INSERT INTO interview_participants (tenant_id, interview_id, participant_type, candidate_id, room_role) VALUES ($1,$2,'candidate',$3,'candidate')`, [north, iv.id, c.id]);
      const booked = new Date(Math.min(Date.now() - 2 * 3600_000, start.getTime() - 3 * DAY));
      await say('interview', iv.id, 'scheduled', `Scheduled ${round.title} for ${c.full_name}`, jordan, booked);
      if (f.done) await say('interview', iv.id, 'completed', `Finished the interview with ${c.full_name}`, who === 'avery' ? avery : ['Nikhil Menon', 'Interviewer', people.nikhil], new Date(end.getTime() - 8 * 60_000));
      else await sendInvite(tx, north, iv.id, 'invite');
      return iv;
    };
    const card = async (iv: any, c: any, score: number, rec: string, strengths: string, gaps: string, r: number[], decided: boolean) => {
      const when = new Date(new Date(iv.actual_ended_at).getTime() + 3 * 3600_000);
      const s = (await tx.one(
        `INSERT INTO scorecards (tenant_id, interview_id, application_id, job_id, candidate_id, reviewer_user_id, overall_score, recommendation, strengths, areas_to_develop, submitted_at, human_reviewed_by, human_reviewed_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
        [north, iv.id, c.app, c.job.id, c.id, iv.interviewer_user_id, score, rec, strengths, gaps, when, decided ? people.jordan : null, decided ? new Date(when.getTime() + 3600_000) : null]))!;
      for (const [i, [cat, name]] of [['technical', 'Technical skill'], ['problem_solving', 'Problem solving'], ['communication', 'Communication'], ['behavioral', 'Working with others'], ['role_fit', 'Fit for the role']].entries()) {
        await tx.q('INSERT INTO scorecard_criteria_ratings (tenant_id, scorecard_id, criterion_name, category, rating_score) VALUES ($1,$2,$3,$4,$5)', [north, s.id, name, cat, r[i]]);
      }
      await say('report', s.id, 'scorecard_submitted', `Submitted feedback for ${c.full_name}: ${score}/100, ${rec}`, iv.interviewer_user_id === people.avery ? avery : ['Nikhil Menon', 'Interviewer', people.nikhil], when);
      if (decided) await say('report', s.id, 'decision', `Decided to ${rec} ${c.full_name}`, jordan, new Date(when.getTime() + 3600_000));
      return s;
    };
    const note = (iv: any, ms: number, text: string) => tx.q('INSERT INTO interview_bookmarks (tenant_id, interview_id, created_by, timestamp_ms, note) VALUES ($1,$2,$3,$4,$5)', [north, iv.id, iv.interviewer_user_id, ms, text]);

    // Past interviews
    const a1 = await interview(cands.anika, data.rounds[0], 'avery', at(workday(-2), '16:00'), { done: true });
    await note(a1, 312_000, 'Explained how she matches candidate IDs against raw events before trusting a number');
    await note(a1, 1_284_000, 'Caught the time zone problem in the example on her own');
    await card(a1, cands.anika, 86, 'advance', 'Breaks a vague question into clear steps. Gave a real example of finding a double-counting problem by comparing totals with the source system.', 'Has not set up automatic alerts for bad data yet.', [88, 87, 90, 82, 84], false);
    const s1 = await interview(cands.sneha, eng.rounds[1], 'nikhil', at(workday(-6), '11:00'), { done: true });
    await note(s1, 905_000, 'Chose to enforce customer separation in the database as well as in code, and said why');
    await card(s1, cands.sneha, 91, 'advance', 'Very strong on API design and PostgreSQL. Explained trade-offs without being asked and gave numbers from real work.', 'Could say more about how she would bring junior engineers along.', [94, 92, 88, 86, 93], true);
    const d1 = await interview(cands.divya, data.rounds[0], 'avery', at(workday(-5), '15:00'), { done: true });
    await card(d1, cands.divya, 89, 'advance', 'Deep funnel analysis experience. Asked good questions about the goal before touching the data.', 'Less used to working without a data engineering team.', [90, 88, 86, 90, 91], true);
    const r1 = await interview(cands.arjun, eng.rounds[1], 'nikhil', at(workday(-7), '15:00'), { done: true });
    await card(r1, cands.arjun, 48, 'decline', 'Good energy and solid React basics for two years of experience.', 'No backend or AWS experience yet, which this role needs from day one.', [40, 45, 65, 60, 35], true);
    const late = await interview(cands.aarav, eng.rounds[1], 'avery', at(workday(-3), '10:30'), { done: true });

    // Coming up. The first one starts in a few minutes, so the interview room can be tried straight away.
    const soon = new Date(Math.ceil((Date.now() + 5 * 60_000) / 300_000) * 300_000);
    const m1 = await interview(cands.maya, design.rounds[0], 'avery', soon);
    const ro = await interview(cands.rohan, eng.rounds[1], 'avery', at(workday(1), '10:30'));
    await interview(cands.aarav, eng.rounds[2], 'nikhil', at(workday(2), '14:30'));
    await interview(cands.sneha, eng.rounds[2], 'alex', at(workday(3), '18:30'));

    await queueTask(tx, north, { category: 'overdue_feedback', team: 'interviewer', title: 'Feedback is late for Aarav Kulkarni', detail: 'Senior Full-Stack Engineer. Waiting on Avery Brooks.', jobId: eng.id, candidateId: cands.aarav.id, interviewId: late.id, dueHours: 5 });
    await queueTask(tx, north, { category: 'question_review', title: 'Approve questions for the Team interview round', detail: 'Product Designer. The round cannot be scheduled until its questions are approved.', jobId: design.id, dueHours: 26, ownerId: people.priya });
    await alert(tx, north, { roles: ['org_admin', 'recruiter'] }, { title: 'Feedback is ready to review', detail: 'Avery Brooks scored Anika Shah 86/100 for Data Analyst.', type: 'report', id: (await tx.one('SELECT id FROM scorecards WHERE interview_id = $1', [a1.id]))!.id });
    await alert(tx, north, { users: [people.avery] }, { severity: 'warning', title: 'Feedback is late', detail: 'Please submit your feedback for Aarav Kulkarni.', type: 'interview', id: late.id });
    await alert(tx, north, { users: [people.avery] }, { title: 'New interview assigned to you', detail: 'Maya Chen, Product Designer', type: 'interview', id: m1.id });
    await say('compliance', north, 'updated', 'Turned on required consent for every interview', isha, new Date(Date.now() - 20 * DAY));
    void ro;
    for (const j of [eng, design, data]) await refreshScoreboard(tx, north, j.id);
  });

  await withTenant(meridian, async (tx) => {
    const j = (await tx.one(`INSERT INTO jobs (tenant_id, title, department, location, work_mode, jd_raw_text, must_have_skills, created_by, experience_min_yrs) VALUES ($1,'Risk Analyst','Risk','Mumbai','onsite','Review lending risk and report on it using SQL and Excel. 3 or more years of experience.','{"SQL","Excel"}',$2,3) RETURNING *`, [meridian, people.dev]))!;
    await tx.q(`INSERT INTO job_rounds (tenant_id, job_id, round_order, title, interview_mode) VALUES ($1,$2,1,'Hiring manager interview','human_video')`, [meridian, j.id]);
    const c = (await tx.one(`INSERT INTO candidates (tenant_id, full_name, email, resume_summary, total_experience_yrs, parsed_profile_json) VALUES ($1,'Tara Bose','tara.bose@mail.example','4 years in credit risk. SQL and Excel.',4,'{"skills":["SQL","Excel"]}') RETURNING id`, [meridian]))!;
    await tx.q(`INSERT INTO applications (tenant_id, job_id, candidate_id, stage, ai_match_score, ai_match_rationale) VALUES ($1,$2,$3,'shortlisted',100,'Has 2 of 2 must-have skills; 4 years against 3 asked.')`, [meridian, j.id, c.id]);
    await tx.q(`INSERT INTO entity_audit_logs (tenant_id, entity_type, entity_id, action, summary_text, actor_name, actor_role, actor_user_id) VALUES ($1,'job',$2,'created','Created the job Risk Analyst','Dev Patel','Recruiter',$3)`, [meridian, j.id, people.dev]);
  });
}
