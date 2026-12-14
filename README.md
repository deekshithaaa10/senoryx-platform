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
| `npm test` | Checks the backend rules (46 tests) |
| `npm run typecheck` | Checks the code for type mistakes |
| `npm run db:reset` | Deletes local data. Sample data returns on the next start. Stop the site first |

## Try an interview

1. Run `npm run db:reset`, then `npm run dev`. Maya Chen's interview starts about 10 minutes later.
2. Sign in as Isha Rao. Open the bell, then **Test inbox**, and open the link in Maya's invitation. That is the candidate's side.
3. In another tab, sign in as Avery Brooks and press **Join**.
4. End the interview, send feedback, then sign in as Isha Rao and decide under **Reports**.

## Try Copilot

Sign in as Jordan Lee and press **Copilot** at the top. Some things to type:

- `Find people who know Kafka`
- `Schedule Kabir with Avery` (it asks for the day and time)
- `Message Maya: see you soon`
- `Take the next task`

Copilot uses your own account for everything, so it can never do more than you can. It asks before it writes to anyone or books anything. Hiring decisions, cancelling and deleting are left to people.

**Work queue > Automatic** shows what Senoryx handled by itself. When an invitation bounces, it tries SMS, then WhatsApp, and only then opens a task.

## Where things are

| Folder | What is in it |
|---|---|
| `apps/web` | The website (Next.js, Tailwind). Colours and themes are in `app/globals.css` |
| `services/core-node` | The eight backend services from the technical design |
| `services/intelligent` | Copilot, the AI router, prompts, search by meaning, and the automatic fixes |
| `services/gateway` | Puts the services behind one address, and creates the sample data |
| `services/workers` | Messages, webhooks, reminders, late feedback, deleting old recordings |
| `packages/server-kit` | Database access, sign-in, errors, files, skill matching |
| `db/migrations` | The PostgreSQL schema. 001 and 002 are the originals; 003 adds what the app needed, and 400 adds the queue, alerts and Copilot |
| `tests` | Backend tests |

## Stand-ins to replace before real use

| Real service in the design | What runs now |
|---|---|
| SES, Twilio, WhatsApp | Messages go to the Test inbox. Nothing leaves your computer. On a real server nobody can sign in until email is connected in `packages/server-kit/providers.ts` |
| Gemini, OpenAI, Bedrock | Fixed rules in `services/intelligent/stand-in.ts` that understand common sentences. Connect real models in `services/intelligent/providers.ts`, then run the 30 commands in `tests/evals` against them |
| Cognito | Our own 6-digit email codes |
| VideoSDK | Video goes straight between the two browsers. No recording or transcript, and strict office networks may block it |
| S3, KMS | Files in `.data/files`, and a key in `.data/local-secret` |
| Razorpay | A platform admin marks invoices as paid by hand |
| Cronofy | "Add to calendar" downloads a calendar file |

Settings for a real server are listed in `.env.example`.

## Uses rules, not AI

Reading a job description, the skill match score, "Suggest from the bank" and the Ctrl+K search all use plain rules. Copilot does too until a real AI model is connected.

## Left for the end, as planned

AI voice and avatar interviews, live AI interviewing, AI-written questions, and the identity check on video. Rounds can already be marked as AI, but they cannot be scheduled.
