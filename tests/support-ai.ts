// A small AI router the tests control: each test says what it answers, and can act before it does.
import { createServer } from 'node:http';
import { config } from '../packages/server-kit/config.ts';

const TOKEN = 'test-only-token';
config.internalToken = TOKEN;
type Answer = (prompt: string, variables: any, call: number) => unknown;
export interface Router { url: string; calls: { prompt: string; variables: any }[]; answer: Answer; use(a: Answer): void; close(): void }

/**
 * Speaks like Akhil's llm-router-service: it wants the internal token, the company, the task and plain text values, and
 * puts the model's answer in `text`. An object is written out as JSON. tests/s2-ai-router.test.ts calls the real one.
 */
export async function startRouter(): Promise<Router> {
  const r = { url: '', calls: [] as Router['calls'], answer: (() => '') as Answer } as Router;
  const server = createServer((req, res) => {
    let b = '';
    req.on('data', (d) => (b += d));
    req.on('end', async () => {
      const { tenant_id, task_type, prompt_key, variables } = JSON.parse(b);
      r.calls.push({ prompt: prompt_key, variables });
      const fits = req.headers['x-internal-token'] === TOKEN && tenant_id && task_type && Object.values(variables).every((v) => typeof v === 'string');
      const out = fits && req.url === '/internal/llm/complete' ? await r.answer(prompt_key, variables, r.calls.length) : undefined;
      res.statusCode = out === undefined ? 503 : 200;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(out === undefined ? { error: { code: 'INC_AI_001' } } : { text: typeof out === 'string' ? out : JSON.stringify(out) }));
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  r.url = `http://127.0.0.1:${(server.address() as any).port}`;
  r.use = (a) => { r.calls.length = 0; r.answer = a; config.aiRouterUrl = r.url; };
  r.close = () => { server.closeAllConnections(); server.close(); };
  return r;
}
/** A server nobody connected to a router. */
export const noRouter = () => { config.aiRouterUrl = undefined; };

export const DEADLINE = config.aiDeadlineMs;
/** Runs with a short deadline, against a router that answers after it. Then waits for that late answer to arrive. */
export async function hurried<T>(router: Router, late: unknown, fn: () => Promise<T>): Promise<T> {
  let answered!: () => void;
  const wasAnswered = new Promise<void>((ok) => { answered = ok; });
  router.use(async () => { await new Promise((ok) => setTimeout(ok, 900)); answered(); return late; });
  config.aiDeadlineMs = 300;
  try {
    const t = performance.now(), out = await fn(), took = performance.now() - t;
    if (took >= 900) throw new Error(`waited ${Math.round(took)} ms for an answer it should have given up on`);
    await wasAnswered;
    await new Promise((ok) => setTimeout(ok, 100));
    return out;
  } finally { config.aiDeadlineMs = DEADLINE; }
}

export const question = (n: number) => ({ question_type: 'technical', question_text: `Suggested question ${n}?`, sample_answer: `A good answer to question ${n}.`, scoring_rubric: `One point for naming trade-off ${n}.` });
export const suggestion = (n = 1, score = 65, reason = 'The role needs solid, not expert, SQL.') =>
  ({ questions: Array.from({ length: n }, (_, i) => question(i + 1)), passing_score: score, passing_reason: reason });
