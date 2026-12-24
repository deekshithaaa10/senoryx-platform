# Senoryx Hiring

Website and backend for running jobs, candidates and human interviews. AI interviews come last and are not built yet.

## Run it

You need Node 22 or newer. Nothing else: the database runs inside the app.

```
npm install
npm run dev
```

Open http://localhost:3000 (use `localhost`, not `127.0.0.1`). The sign-in page lists sample people. Choose one and the code appears on screen.

If another program already uses port 3000, set `PORT` and `WEB_ORIGIN` first, for example to `3001` and `http://localhost:3001`.

| Command | What it does |
|---|---|
| `npm run dev` | Starts the website and the backend, and reloads when code changes |
| `npm run build`, then `npm start` | Runs the faster, built version |
| `npm test` | Checks the backend rules (84 tests). If it runs out of memory, use `npx tsx --test --test-force-exit --test-concurrency=2 tests/*.test.ts` |
| `npm run eval:copilot` | Tries the 596 Copilot requests in `sdd/evals/`, in three sets, and scores the answers. They include questions about how to use the website, and 315 everyday questions (`--only v3`). Free, unless you name a real model |
| `npm run typecheck` | Checks the code for type mistakes |
| `npm run db:reset` | Deletes local data. Sample data returns on the next start. Stop the site first |

## Try an interview

1. Run `npm run db:reset`, then `npm run dev`. Maya Chen's interview starts about 10 minutes later.
2. Sign in as Isha Rao. Open the bell, then **Test inbox**, and open the link in Maya's invitation. That is the candidate's side.
3. In another tab, sign in as Avery Brooks and press **Join**.
4. End the interview, send feedback, then sign in as Isha Rao and decide under **Reports**.

## Try Copilot

Sign in as Jordan Lee and press **Copilot** at the top. Some things to type:

- `Do I have any meetings today`, `who was rejected`, `phone number of Maya Chen`, `is Avery free tomorrow`, `why is hiring slow`
- `Who knows React`, then `only the ones with more than 6 years`
- `Schedule an interview` (it asks who, with whom, and when, one question at a time)
- `Reschedule Rohan's interview to Friday at 4pm`, then `make it 5pm`, then `yes`
- `Find candidates for the Data Analyst job`, then `Move the first one to screening`
- `Create a task to call Maya and assign it to Priya by Friday`
- `Check pending tasks and interviews`
- `How is recruitment going for the Data Analyst job?`
- `Generate a recruitment report for the last 30 days`

Copilot uses your own account for everything, so it can never do more than you can. It waits for a yes before it writes to anyone, books, moves or cancels an interview, changes where a candidate stands, or gives a task to someone else. It says something is done only after the backend confirms it. Deleting, and changing who has access, are left to people. "Meeting" means an interview with a candidate: there is no calendar for other meetings.

Every fact in an answer is read from the app at that moment. The AI only works out what you mean, so it cannot make up a name, a date or a number. When a part of a question could not be used, the answer says so.

On your computer, fixed patterns play the AI, so unusual wording may not be understood. A real model understands free wording, see [Connect real AI](#connect-real-ai).

`Write a job description for a Python developer`, interview questions and other drafts are written by AI and marked as such. They are off until `AI_COPILOT_TEXT=on` is set for the server. Turn it on only after the everyday questions passed with the model you use (step 4 below).

**Work queue > Automatic** shows what Senoryx handled by itself. When an invitation bounces, it tries SMS, then WhatsApp if the person agreed to it, and only then opens a task.

## Where things are

| Folder | What is in it |
|---|---|
| `apps/web` | The website (Next.js, Tailwind). Colours and themes are in `app/globals.css` |
| `services/core-node` | The eight backend services from the technical design |
| `services/intelligent` | Copilot, the AI router, prompts, search by meaning, and the automatic fixes |
| `services/gateway` | Puts the services behind one address, and creates the sample data |
| `services/workers` | Messages, webhooks, reminders, late feedback, deleting old recordings |
| `packages/server-kit` | Database access, sign-in, errors, files, skill matching |
| `db/migrations` | The PostgreSQL schema. 001 and 002 are the originals; 003 adds what the app needed, 400 adds the queue, alerts and Copilot, 401 adds the AI prompts and what real providers need, 402 adds who may be messaged by phone, 403 lets Copilot follow a conversation, 404 holds the rules for erasing a person, for old messages and for AI spending, and 406 lets Copilot answer everyday questions and write drafts. The files that undo 200, 404 and 406 are in `db/rollback` |
| `tests` | Backend tests |

## Stand-ins to replace before real use

| Real service in the design | What runs now |
|---|---|
| SES, Twilio, WhatsApp | On your computer, messages go to the Test inbox and nothing leaves. A real server sends them once it is set up, see [Connect email, SMS and WhatsApp](#connect-email-sms-and-whatsapp). Until email is set up, nobody can sign in there |
| Bedrock, Claude, OpenAI, Gemini | On your computer, fixed rules and example answers. Real models are ready to switch on, see [Connect real AI](#connect-real-ai) |
| Cognito | Our own 6-digit email codes |
| VideoSDK | Video goes straight between the two browsers. No recording or transcript, and strict office networks may block it |
| S3, KMS | Files in `.data/files`, and a key in `.data/local-secret` |
| Razorpay | A platform admin marks invoices as paid by hand |
| Cronofy | "Add to calendar" downloads a calendar file |

Settings for a real server are listed in `.env.example`.

## Ask AI from your own module

One function does it. It works today on your own computer, with example answers in the same shape a real model uses.

```ts
import { aiComplete } from '../../packages/server-kit/ai.ts';

const { text } = await aiComplete({ tenantId, prompt: 'jd_parse', variables: { jd_text } });
const fields = JSON.parse(text); // check it before you use it, like any input
```

| Prompt | Values to pass | Answer (JSON) |
|---|---|---|
| `jd_parse` | `jd_text` | title, skills, experience, place, work mode, pay |
| `jd_enhance` | `job_title`, `jd_text`, `skills` | `description` |
| `question_gen` | `job_title`, `jd_text`, `skills`, `round_title`, `round_format`, `round_minutes` | `questions`, and a suggested passing score with a reason |
| `resume_parse` | `resume_text` | summary, skills, experience, work history. No name or contact details |
| `match_score` | `job_title`, `jd_text`, `must_have_skills`, `nice_to_have_skills`, `profile` | `score`, `reason` |
| `feedback_draft` | `job_title`, `round_title`, `questions`, `transcript`, `bookmarks`, `whiteboard` | scores, strengths, areas to develop, a suggestion |

- Pass every value, as text. An empty one is fine.
- Ask once. If one model fails, the next one is tried for you. Three slow models can take a minute, so pass `timeoutMs` with the longest you can wait, for example `timeoutMs: 25_000`.
- When AI did not work, for any reason, the error code starts with `INC_AI_`: `001` (no usable answer in time), `004` (no such prompt), `005` (no model in an allowed region). Fall back to your own rules, or say that AI is not available.
- `INC_SYS_001` means the call itself is wrong: a value is missing, or the text is too long for the spending limit.
- Do not call it inside a database transaction, because an answer can take several seconds.
- In a test, `connectAi(async () => ({ text: '...' }))` gives your own answers.
- The exact shapes are in `db/migrations/401_prompts_and_providers.sql`. To change a prompt, publish a new version with `POST /v1/internal/prompts/<name>`, with a `tenant_id` if only one organization should get it. Never edit the migration.

## Connect real AI

The AI router picks the model, keeps to the India rule, moves to the next model when one fails, and records the cost in rupees. Data stays in India unless an organization's own admin allows otherwise under **Settings > Privacy**. That switch covers every AI task, not only Copilot.

1. **Give the server access.** For Amazon Bedrock, give the server an AWS role that may call Bedrock, and keep `AWS_REGION=ap-south-1`. For the others, set `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `GEMINI_API_KEY`.
2. **Pick models.** These run only in Mumbai and Hyderabad, so every organization can use them:

   | Use | Bedrock model names |
   |---|---|
   | Answers | `in.anthropic.claude-opus-5`, `in.anthropic.claude-sonnet-5`, `in.anthropic.claude-haiku-4-5-20251001-v1:0`, `in.openai.gpt-5.6-terra`, `in.openai.gpt-5.6-luna` |
   | Search | `amazon.titan-embed-text-v2:0` |

   Claude, OpenAI and Gemini called directly count as outside India. Google does promise it for a few Gemini models in Mumbai, but only with reserved capacity that has to be bought, and the server cannot check that.
3. **Add each model with its price**, in rupees for a million tokens. Take the price from your provider's price page: it decides what is billed and when a call is too expensive.

   ```
   curl -X PUT http://127.0.0.1:4000/v1/internal/llm/models -H "x-internal-token: $INTERNAL_API_TOKEN" -H "content-type: application/json" \
     -d '{"provider":"bedrock","model":"<model name>","region":"in","input_inr_per_mtok":<price>,"output_inr_per_mtok":<price>}'
   ```

   Add `"effort":"low"` (or `medium`, `high`) for a model that can be told how hard to think. Leave it out for Claude Haiku 4.5.
4. **Test Copilot first**, on your own computer, with made-up people. The calls are billed to your account:

   ```
   npm run eval:copilot -- --provider bedrock --model <model name> --region in --input <price> --output <price>
   ```

   Add `--fallback <second model>,<third model>` to try several models together, the way the server uses them, and `--gap 4500` for a plan that allows only a few requests a minute. `--only v3` asks the everyday questions alone. They are about today, so start them between 01:00 and 21:00 in India.

   Add `--save` to keep the score. Later runs of the same model fail if they are more than 2 points worse.
5. **Choose the models for each task**, best first. The tasks are `copilot`, `copilot_text` (the drafts), `embedding` (search, one model only) and the six prompts above. Give `copilot` at least two models: when the first has not answered after 1.5 seconds, the next one is asked as well, and the first answer counts. When no model answers, Copilot still answers common look-up questions by plain rules, and says so.

   ```
   curl -X PUT http://127.0.0.1:4000/v1/internal/llm/routes/copilot -H "x-internal-token: $INTERNAL_API_TOKEN" -H "content-type: application/json" \
     -d '{"models":[{"provider":"bedrock","model":"<first>"},{"provider":"bedrock","model":"<second>"}],"max_cost_inr_per_call":<rupees>}'
   ```

   `max_cost_inr_per_call` is the most one call may cost. The limits that come with the app suit small models. If yours is too low, the command is refused and tells you the amount it needs.

   The answer says `works_in_india`. If it is `false`, that task fails for every organization that has not allowed AI abroad. `GET /v1/internal/llm/models` shows what is set.
6. **Set an amount for a month**, if you want to know when an organization's AI gets expensive. At 80% and at 100% its org admins get an alert in the app and the platform admins get an email. Nothing is stopped. Send `null` to take the amount away.

   ```
   curl -X PUT http://127.0.0.1:4000/v1/internal/llm/budgets/<organization id> -H "x-internal-token: $INTERNAL_API_TOKEN" -H "content-type: application/json" \
     -d '{"monthly_inr":<rupees>}'
   ```

   `GET /v1/internal/llm/budgets` lists every organization with its id, its amount and what it has spent this month.

## Connect email, SMS and WhatsApp

Only a real server (`APP_ENV` is not `local`) sends messages. On your own computer they always go to the Test inbox, whatever is set.

**Email (Amazon SES).**
1. Verify your domain in SES, ask AWS to lift the sandbox limits, and set `EMAIL_FROM`. The server's AWS role needs permission to send.
2. For delivery reports, create an SES configuration set that publishes to a standard SNS topic. Set `SES_CONFIGURATION_SET` and `SES_EVENTS_TOPIC_ARN`.
3. Subscribe `https://<your site>/api/webhooks/ses-sns` to that topic. The server confirms it by itself. Leave "raw message delivery" off, because the signature is in the part it removes.

**SMS and WhatsApp (Twilio).**
1. Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_SMS_FROM` (your registered sender name, or a messaging service starting with `MG`) and `TWILIO_WHATSAPP_FROM`. Delivery reports need no setup.
2. SMS to Indian numbers needs your company, sender name and message text registered first. It can take weeks. Twilio's India page explains how.
3. WhatsApp only goes to people who said yes to it. A recruiter asks, then records it on the candidate's page under **Privacy**.
4. In Twilio, set the address for incoming messages to `https://<your site>/api/webhooks/twilio`, for your WhatsApp sender and any number people can reply to. When someone writes STOP, SMS and WhatsApp to them both end, until they write START. Nobody can reply to a sender name, so tell people another way to opt out.
5. WhatsApp delivers our messages only in wording it has approved. So your own words go by email or SMS, and WhatsApp is left out until a template is linked. After approval, link it. `variables` says what goes in `{{1}}`, `{{2}}` and so on: `name`, `intro`, `job`, `organization`, `time` or `link`.

   ```
   curl -X PUT http://127.0.0.1:4000/v1/internal/whatsapp-templates/candidate_invite -H "x-internal-token: $INTERNAL_API_TOKEN" -H "content-type: application/json" \
     -d '{"content_sid":"HX...","variables":["name","job","organization","time","link"]}'
   ```

   `GET /v1/internal/whatsapp-templates` shows what is linked.

Every report is checked for the company's own signature, and anything else is refused. If a company does not answer, the message may already be on its way, so it is never sent twice: invitations go to the automatic recovery instead. An out-of-office reply is not a failure, so the invitation link keeps working.

## Uses rules, not AI

Reading a job description, the skill match score, "Suggest from the bank" and the Ctrl+K search all use plain rules. Copilot does too until a real AI model is connected. The prompts for the AI versions of these are ready, see [Ask AI from your own module](#ask-ai-from-your-own-module).

## Left for the end, as planned

AI voice and avatar interviews, live AI interviewing, AI-written questions, and the identity check on video. Rounds can already be marked as AI, but they cannot be scheduled.
