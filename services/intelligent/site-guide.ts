import { HIRING, INTERVIEWERS, type Role } from '../../packages/server-kit/http.ts';

// The site guide (spec S6, REQ-11 and BR-13): how to do things on the website, for each role. The AI model only chooses
// a topic by its id, and the answer is the text below, so Copilot cannot make up a menu or a button. Names in quotes are
// the ones the website shows, and a test checks that each of them is still in the website's code. When a page changes,
// change its topic here.

export interface Topic {
  id: string;
  /** What the AI model reads to choose the topic. */
  about: string;
  /** Who can do it. */
  roles: Role[];
  /** "{interviews}" becomes the name of the interviews page in the person's own menu. */
  steps: string;
  /** The page it is done on. */
  link?: string;
  /** The answer for everyone else: who can do it. Never a link, because they cannot use the page. */
  others: string;
  /** Copilot leaves this to people, and answers with these steps when it is asked to do it (BR-8). */
  people?: true;
  /** Copilot can do this too (EC-8): the request that a button sends, and the tool that does it. */
  offer?: { message: string; tool: string };
}

const EVERYONE: Role[] = [...INTERVIEWERS, 'ai_operator'], TEAM: Role[] = [...HIRING, 'internal_interviewer'];
const ADMIN: Role[] = ['org_admin'], EXPERT: Role[] = ['external_expert'];
const BY_HIRING = 'Recruiters and organization admins do this.';
const BY_ADMIN = 'An organization admin does this, under "Settings and team".';
const BY_INTERVIEWERS = 'Interviewers do this, for the interviews they take.';
const FOR_EXPERTS = 'Only external experts have this page.';

export const NOT_COVERED = 'I do not have steps for that yet.';

/** The steps for one role, with the names of that role's own menu. */
export const guideText = (t: Topic, role: string) => t.steps.replaceAll('{interviews}', (HIRING as string[]).includes(role) ? 'Interviews' : 'My interviews');

export const GUIDE: Topic[] = [
  // ---- Your account
  { id: 'sign_in', about: 'signing in, passwords and sign-in codes', roles: EVERYONE, others: '',
    steps: 'There is no password. On the sign-in page, type your work email and choose "Send me a code". We email you a 6-digit code: type it in and you are signed in. If it does not arrive, choose "Send a new code".' },
  { id: 'sign_out', about: 'signing out or logging out', roles: EVERYONE, others: '',
    steps: 'Choose "Sign out", the button next to your name at the bottom of the menu on the left.' },
  { id: 'profile', about: 'changing your own name or phone number, or the light or dark theme', roles: EVERYONE, link: '/profile', others: '',
    steps: 'Choose your name at the bottom of the menu to open "Your profile". Change your name or phone under "Your details" and choose "Save". Pick light or dark under "Theme". Your email, role and organization are under "Account", and only an organization admin can change your role.' },
  { id: 'switch_organization', about: 'switching to another organization or workspace', roles: EVERYONE, others: '',
    steps: 'If you belong to more than one organization, choose it in the "Organization" list at the top of the menu on the left.' },
  { id: 'search', about: 'searching for a person, job or interview, or jumping to a page', roles: HIRING, others: 'Use the menu on the left to open your pages.',
    steps: 'Choose "Search or jump to" at the top of the page, or press "Ctrl K". Type a name, an email, a job or the name of a page, and choose a result.' },

  // ---- Jobs
  { id: 'create_job', about: 'creating a new job or job opening', roles: HIRING, link: '/jobs', others: BY_HIRING, offer: { message: 'Create a job', tool: 'create_job' },
    steps: 'Open "Jobs" and choose "Create a job". Paste the job description and choose "Read the description", or choose "Fill it in myself". Check the details and choose "Create job". A new job starts as a draft.' },
  { id: 'job_rounds', about: 'adding interview rounds and questions to a job, and getting the questions approved', roles: HIRING, link: '/jobs', others: BY_HIRING,
    steps: 'Open the job from "Jobs" and choose "Add a round". Add questions with "Write a question", "Choose from the bank" or "Suggest from the bank". When they are ready, choose "Ask for approval". "Approve questions" makes the round ready for interviews.' },
  { id: 'edit_job', about: "changing a job's details or its status, such as opening, pausing or closing it", roles: HIRING, link: '/jobs', others: BY_HIRING,
    steps: 'Open the job from "Jobs" and choose "Edit job". Change the details or the "Status" and choose "Save changes". When a job can no longer be changed, its page says so.' },

  // ---- Candidates
  { id: 'add_candidate', about: 'adding one new candidate, with or without a resume', roles: HIRING, link: '/candidates', others: BY_HIRING,
    steps: 'Open "Candidates" and choose "Add a candidate". Fill in their name and email, add a resume if you have one, pick a job if they are for one, and choose "Add candidate". You can also choose "Add a candidate" on a job\'s page.' },
  { id: 'import_candidates', about: 'adding many candidates at once from a CSV file or a spreadsheet', roles: HIRING, link: '/candidates', others: BY_HIRING,
    steps: 'Open "Candidates" and choose "Import a list". Add a CSV file or paste the rows, pick a job if they are all for one, and choose "Import".' },
  { id: 'find_candidates', about: 'finding candidates by name, email or skill', roles: HIRING, link: '/candidates', others: BY_HIRING, offer: { message: 'Find people who know Kafka', tool: 'find_candidates' },
    steps: 'Open "Candidates" and type in "Search name, email or skill". You can also ask me to find people, for example by a skill.' },
  { id: 'add_to_job', about: 'putting a candidate you already have on a job', roles: HIRING, link: '/candidates', others: BY_HIRING,
    steps: 'Open the candidate from "Candidates". Choose "Add to a job", pick the job and choose "Add".' },
  { id: 'stages', about: 'what the hiring stages mean, such as screening, shortlisted or reviewed, and how they differ', roles: EVERYONE, others: BY_HIRING,
    steps: 'For each job a person is at one stage. Applied: they are on the job, and nobody has chosen yet. Shortlisted: they were chosen for a closer look. Screening: a first check is under way. Interview: they are in the interview rounds. Reviewed: feedback from an interview is there. Offer: the job was offered to them. Hired: they got the job. Rejected: the company said no. Withdrawn: they no longer want the job.' },
  { id: 'change_stage', about: "changing a candidate's stage: shortlist, advance, offer, hire or reject", roles: HIRING, link: '/candidates', others: BY_HIRING,
    steps: 'Open the candidate from "Candidates". Under "Jobs", change the stage next to the job. You can also ask me, for example to move someone to the next stage.' },
  { id: 'message_candidate', about: 'writing an email or a message to a candidate', roles: HIRING, link: '/candidates', others: BY_HIRING,
    steps: 'Open the candidate from "Candidates" and choose "Message". Write the "Subject" and the message, and choose "Send".' },
  { id: 'merge_duplicate', about: 'merging two records of the same candidate', roles: HIRING, link: '/candidates', others: BY_HIRING,
    steps: 'Open one of the two from "Candidates" and choose "Merge a duplicate". Find the other record and confirm.' },
  { id: 'erase_candidate', about: "deleting a candidate or erasing a candidate's personal data", people: true, roles: ADMIN, link: '/candidates', others: "An organization admin does this, on the candidate's page.",
    steps: 'Open the candidate from "Candidates" and choose "Erase personal data", then "Erase for good". Their name, contact details, resume, notes and recordings are removed and cannot be brought back.' },

  // ---- Interviews
  { id: 'schedule_interview', about: 'booking or scheduling an interview', roles: HIRING, link: '/interviews', others: BY_HIRING, offer: { message: 'Schedule an interview', tool: 'schedule_interview' },
    steps: 'Open "{interviews}" and choose "Schedule an interview", or choose it on the candidate\'s page. Pick the round, the interviewer, the day and the start time, and choose "Schedule and send invitation". The candidate needs to be on a job with a round whose questions are approved.' },
  { id: 'change_interview', about: 'moving, rescheduling or cancelling an interview, or sending its link again', roles: HIRING, link: '/interviews', others: BY_HIRING,
    steps: 'Open the interview from "{interviews}". Choose "Change time" to move it, "Cancel interview" to cancel it, or "Send the link again" to send a new invitation.' },
  { id: 'join_interview', about: 'joining an interview you are taking', roles: INTERVIEWERS, link: '/interviews', others: BY_INTERVIEWERS,
    steps: 'Open "{interviews}" and choose "Join" next to the interview when it is time.' },
  { id: 'decline_interview', about: 'telling the recruiter that you cannot take an interview', roles: INTERVIEWERS, link: '/interviews', others: BY_INTERVIEWERS,
    steps: 'Open the interview from "{interviews}" and choose "I cannot". Say why, and the recruiter is told.' },
  { id: 'give_feedback', about: 'giving feedback or a scorecard after an interview', roles: INTERVIEWERS, link: '/interviews', others: BY_INTERVIEWERS,
    steps: 'Open "{interviews}", choose "Waiting for feedback", and choose "Give feedback" next to the interview. Rate each area, choose your overall view, add your own words, and send it.' },
  { id: 'interview_report', about: "seeing an interview's report, scores or transcript", roles: INTERVIEWERS, link: '/interviews', others: BY_INTERVIEWERS,
    steps: 'Open "{interviews}", choose "Finished", and choose "See report" next to the interview.' },
  { id: 'availability', about: 'adding the weekly hours when you are free to interview', roles: ['internal_interviewer', 'external_expert'], link: '/availability', others: 'Interviewers add their own free hours, under "My availability". You can also tell me when you are free.',
    steps: 'Open "My availability" and choose the days and the hours under "Add hours". Then choose "Add these hours". They count every week.' },

  // ---- Work Queue, alerts and messages
  { id: 'work_queue', about: 'using the Work Queue: taking, finishing, handing over or putting back a task', roles: TEAM, link: '/queue', others: 'Recruiters, organization admins and internal interviewers use the "Work queue".', offer: { message: 'Show open tasks', tool: 'list_tasks' },
    steps: 'Open "Work queue". Choose "Take it" on a task under "To do". Your tasks are under "Mine": choose "Mark done" when it is done, "Hand over" to give it to a teammate, or "Put it back" for someone else.' },
  { id: 'add_task', about: 'adding a new task to the Work Queue', roles: HIRING, link: '/queue', others: BY_HIRING,
    steps: 'Open "Work queue" and choose "Add a task". Say what needs doing, who can take it and when it is due, and choose "Add task".' },
  { id: 'alerts', about: 'reading your alerts and notifications, and marking them as read', roles: EVERYONE, link: '/alerts', others: '', offer: { message: 'Do I have any alerts?', tool: 'list_alerts' },
    steps: 'Choose the bell at the top of the page to open "Alerts". Choose "Mark all as read" once you have seen them.' },
  { id: 'messages_sent', about: 'seeing the emails and messages sent to candidates, and sending one again', roles: HIRING, link: '/alerts', others: BY_HIRING,
    steps: 'Open "Alerts" and choose "Messages sent". A message that did not arrive can be sent again with "Send again".' },
  { id: 'what_gets_sent', about: 'choosing which invitations, reminders and messages are sent, and by email, SMS or WhatsApp', roles: ADMIN, link: '/alerts', others: 'An organization admin changes this, under "Alerts" and "What gets sent".',
    steps: 'Open "Alerts" and choose "What gets sent". Turn each message and each channel on or off.' },

  // ---- Reports and other pages
  { id: 'reports', about: 'seeing recruitment numbers and downloading reports', roles: HIRING, link: '/reports', others: BY_HIRING, offer: { message: 'Make a report for the last 30 days', tool: 'recruitment_report' },
    steps: 'Open "Reports". "Numbers" shows how recruitment went over a period, "Interview feedback" lists the feedback, and "Downloads" gives you a spreadsheet.' },
  { id: 'activity', about: 'seeing who did what: the activity history', roles: HIRING, link: '/activity', others: BY_HIRING,
    steps: 'Open "Activity history". Pick a person or an area to narrow it down, choose "Show older" for more, and "Download" to save it.' },
  { id: 'question_bank', about: 'using the question bank', roles: HIRING, link: '/question-bank', others: BY_HIRING,
    steps: 'Open "Question bank". Search by question or skill, choose "Write a question" to add your own, or "Use this question" to put one in a job.' },

  // ---- Settings and team
  { id: 'invite_teammate', about: 'inviting a teammate or colleague', roles: ADMIN, link: '/settings', others: BY_ADMIN,
    steps: 'Open "Settings and team". Under "Team", choose "Invite someone", fill in their full name, work email and role, and choose "Send invitation".' },
  { id: 'team_access', about: "changing a teammate's role, or removing a teammate by turning their access off", people: true, roles: ADMIN, link: '/settings', others: BY_ADMIN,
    steps: 'Open "Settings and team". Under "Team", change the role next to the person, or choose "Turn off access". You can turn access back on later.' },
  { id: 'organization', about: "changing the organization's details", roles: ADMIN, link: '/settings', others: BY_ADMIN,
    steps: 'Open "Settings and team" and choose "Organization".' },
  { id: 'privacy_settings', about: 'how long data is kept, the permissions candidates are asked for, and AI outside India', roles: ADMIN, link: '/settings', others: BY_ADMIN,
    steps: 'Open "Settings and team" and choose "Privacy". Set how long data is kept under "Keep for", which permissions candidates are asked for, and whether AI services outside India may be used.' },
  { id: 'connect_ats', about: 'connecting an ATS such as Zoho Recruit, API keys and webhooks', roles: ADMIN, link: '/settings', others: BY_ADMIN,
    steps: 'Open "Settings and team" and choose "Connect your ATS". API keys and webhooks are there too.' },
  { id: 'billing', about: 'the plan, credits and invoices of the organization', roles: ADMIN, link: '/settings', others: BY_ADMIN,
    steps: 'Open "Settings and team" and choose "Plan and billing".' },

  // ---- Experts
  { id: 'expert_approval', about: 'getting approved as an expert: your work, documents, bank details and hours', roles: EXPERT, link: '/onboarding', others: FOR_EXPERTS,
    steps: 'Open "Approval". Fill in "About your work", add your "Documents", give "Where to pay you" (account number, IFSC code and PAN) and "Your hours", and choose "Send for approval".' },
  { id: 'earnings', about: 'your earnings and payments as an expert', roles: EXPERT, link: '/earnings', others: FOR_EXPERTS,
    steps: 'Open "Earnings" to see what you have been paid, what is on the way, and each invoice.' },
];
