import { z } from 'zod';
import { withSystem, withTenant, type Tx } from '../../packages/server-kit/db.ts';
import { HIRING, actor, db, service, staff } from '../../packages/server-kit/http.ts';
import { log } from '../../packages/server-kit/log.ts';
import { normalizeSkill, SKILLS } from '../../packages/server-kit/matching.ts';
import { withTrace } from '../../packages/server-kit/trace.ts';
import { embed } from './llm-router-service.ts';

// Search by meaning. Resumes and job descriptions are cut into pieces and stored as vectors next to the
// organization's other data, where the same row security applies: a search can never reach another organization.
export const search = service();

type Kind = 'resume' | 'jd';
// What each kind is made of. `stamp` changes whenever the text might have, so nothing else has to announce a change.
const SOURCE: Record<Kind, string> = {
  resume: `SELECT c.id, c.full_name, c.email::text AS email, c.phone_e164 AS phone, concat_ws(E'\\n', c.resume_summary, d.extracted_text) AS text, c.parsed_profile_json->'skills' AS must, NULL::jsonb AS nice, md5(concat_ws('|', c.updated_at, d.id, $1::text)) AS stamp
     FROM candidates c LEFT JOIN LATERAL (SELECT id, extracted_text FROM candidate_documents WHERE candidate_id = c.id AND doc_type = 'resume' ORDER BY is_primary DESC, created_at DESC LIMIT 1) d ON TRUE
    WHERE c.deleted_at IS NULL AND c.erased_at IS NULL`,
  jd: `SELECT j.id, NULL AS full_name, NULL AS email, NULL AS phone, concat_ws(E'\\n', j.title, j.department, j.jd_raw_text) AS text, to_jsonb(j.must_have_skills) AS must, to_jsonb(j.nice_to_have_skills) AS nice, md5(concat_ws('|', j.updated_at, $1::text)) AS stamp
     FROM jobs j WHERE j.deleted_at IS NULL`,
};

/** Part of every resume's stamp. A new value builds them all again, 25 at a time. */
const NAME_RULES = 'names-2';
const withoutEmails = (text: string) => text.replace(/[\p{L}\p{M}\p{N}_.+@-]+/gu, (run) => (/[^@]@[^@.]+\.[^@]/.test(run) ? ' ' : run));
export const withoutContacts = (text: string) => withoutEmails(text).replace(/\+?\(?\d[\d\s().-]{8,}\d/g, ' ').replace(/\s+/g, ' ').trim();

// Two letters of an Indian script can be held together by a mark that is no letter itself.
const LETTER = '[\\p{L}\\p{M}\\u200c\\u200d]', WORD = new RegExp(`${LETTER}+`, 'gu'), JOIN = /^[ \t\u00a0._'’ʼ-]{1,3}$/;
const plainly = (s: string) => s.replace(/[\u200c\u200d]/g, '').toLowerCase();
const oneOf = (words: string[]) => `(?:${[...words].sort((a, b) => b.length - a.length).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`;

/** Whether a word is made of parts of the name and nothing else: 2 with a part of two letters or more, 1 with single letters only, 0 when it is another word. */
function madeOf(word: string, parts: string[], longest: number) {
  if (word.length > longest) return 0;
  const best: number[] = [1];
  for (let i = 0; i < word.length; i++) if (best[i]) for (const p of parts) if (word.startsWith(p, i)) best[i + p.length] = Math.max(best[i + p.length] ?? 0, best[i], [...p].length > 1 ? 2 : 1);
  return best[word.length] ?? 0;
}
/**
 * A name or address adds nothing to a skills search, so it is taken out before the text goes to any AI model (NFR-4).
 * Names go as whole words, so "Developer" stays for someone called Dev. Parts written together, as in "devpatel" or
 * "Dev_Patel_CV.pdf", go as well. A single letter goes only next to another part of the name. The text is read once from
 * start to end, because people upload long and strange ones.
 */
function anonymous(text: string, r: any) {
  const parts = [...new Set((plainly((r.full_name ?? '').normalize('NFC')).match(WORD) ?? []) as string[])], long = parts.filter((p) => [...p].length > 2);
  const contacts = [r.email, r.phone, r.phone?.replace(/^\+\d{2}/, '')].filter(Boolean);
  let t = text.normalize('NFC');
  if (contacts.length) t = t.replace(new RegExp(oneOf(contacts), 'giu'), ' ');
  t = withoutEmails(t); // before the names, which an address can hold
  if (long.length > 1) {
    // Two different parts, so that "human management" stays for someone called Man. Joined by a sign they are whole words, and
    // so is "Patel" in "Dev_PatelCV", but not "Dev" in "Patel_Developer".
    const two = (join: string) => `(?:${long.map((p) => `${oneOf([p])}${join}${oneOf(long.filter((x) => x !== p))}`).join('|')})`;
    const small = /\p{Ll}/u, big = /\p{Lu}/u, letter = new RegExp(LETTER, 'u');
    t = t.replace(new RegExp(`${two('')}${oneOf(long)}*`, 'giu'), ' ').replace(new RegExp(two('[._-]'), 'giu'), (found, at: number, all: string) => {
      const before = all[at - 1] ?? ' ', after = all[at + found.length] ?? ' ';
      return (!letter.test(before) || (small.test(before) && big.test(found[0]))) && (!letter.test(after) || (small.test(found.at(-1)!) && big.test(after))) ? ' ' : found;
    });
  }
  const longest = parts.join('').length, out: string[] = [];
  let kept = 0, run: { from: number; to: number; name: boolean } | undefined;
  const close = () => { if (run?.name) { out.push(t.slice(kept, run.from), ' '); kept = run.to; } run = undefined; };
  for (const m of t.matchAll(WORD)) {
    const to = m.index + m[0].length;
    let made = madeOf(plainly(m[0]), parts, longest);
    // The letter in "C++", "C/C++", "R&D" or "K8s" is no initial.
    if (made === 1 && (/[+#&/\p{N}]/u.test(t[to] ?? '') || /[&\p{N}]/u.test(t[m.index - 1] ?? ''))) made = 0;
    if (run && !(made && JOIN.test(t.slice(run.to, m.index)))) close();
    if (made) run = { from: run?.from ?? m.index, to, name: made === 2 || Boolean(run?.name) };
  }
  close();
  return withoutContacts(out.join('') + t.slice(kept));
}
/** Pieces of about 900 characters, cut at a space, each repeating the last few words of the one before. */
function pieces(text: string) {
  const out: string[] = [];
  for (let at = 0; at < text.length && out.length < 12;) {
    const stop = at + 900 >= text.length ? text.length : Math.max(text.lastIndexOf(' ', at + 900), at + 450);
    out.push(text.slice(at, stop).trim());
    at = stop >= text.length ? stop : stop - 120;
  }
  return out.length ? out : ['(no details yet)'];
}

async function indexTenant(tenantId: string, kind: Kind, version: string) {
  const changed = await withTenant(tenantId, async (tx) => {
    await tx.q(`DELETE FROM document_embeddings e WHERE e.source_type = $1 AND NOT EXISTS (SELECT 1 FROM (${SOURCE[kind].replace('$1::text', '$2::text')}) s WHERE s.id = e.source_id)`, [kind, version]);
    return tx.q(`SELECT s.* FROM (${SOURCE[kind]}) s LEFT JOIN document_embeddings e ON e.source_type = $2 AND e.source_id = s.id AND e.chunk_index = 0 WHERE e.metadata_json->>'stamp' IS DISTINCT FROM s.stamp LIMIT 25`, [version, kind]);
  });
  for (const r of changed) {
    const texts = pieces(anonymous([r.text, ...(r.must ?? [])].filter(Boolean).join(' '), r));
    const { vectors, model } = await embed(tenantId, texts);
    await withTenant(tenantId, async (tx) => {
      // Locked and read again: an erasure that happened meanwhile wins, and one that starts now waits and then clears this.
      await tx.q(`SELECT 1 FROM ${kind === 'resume' ? 'candidates' : 'jobs'} WHERE id = $1 FOR SHARE`, [r.id]);
      if (!(await tx.one(`SELECT 1 AS x FROM (${SOURCE[kind]}) s WHERE s.id = $2 AND s.stamp = $3`, [version, r.id, r.stamp]))) return;
      await tx.q('DELETE FROM document_embeddings WHERE source_type = $1 AND source_id = $2', [kind, r.id]);
      for (const [i, text] of texts.entries()) {
        await tx.q('INSERT INTO document_embeddings (tenant_id, source_type, source_id, chunk_index, chunk_text, embedding, metadata_json) VALUES ($1,$2,$3,$4,$5,$6::vector,$7) ON CONFLICT (tenant_id, source_type, source_id, chunk_index) DO NOTHING',
          [tenantId, kind, r.id, i, text, JSON.stringify(vectors[i]), JSON.stringify({ model, stamp: r.stamp })]);
      }
      await linkSkills(tx, tenantId, kind === 'resume' ? 'candidate' : 'job', r);
    });
  }
  return changed.length;
}

/** Every spelling of a skill ("k8s", "Kubernetes") points to one entry in the shared list. */
async function linkSkills(tx: Tx, tenantId: string, type: 'candidate' | 'job', r: any) {
  await tx.q('DELETE FROM entity_skill_links WHERE entity_type = $1 AND entity_id = $2', [type, r.id]);
  for (const [level, names] of [[type === 'job' ? 'must_have' : 'required', r.must], ['nice_to_have', r.nice]] as const) {
    if (names?.length) await tx.q(
      `INSERT INTO entity_skill_links (tenant_id, entity_type, entity_id, skill_id, requirement_level) SELECT $1, $2, $3, id, $4 FROM skills_taxonomy WHERE canonical_name = ANY($5::text[]::citext[]) ON CONFLICT (entity_type, entity_id, skill_id) DO NOTHING`,
      [tenantId, type, r.id, level, names.map(normalizeSkill)]);
  }
}

/** Brings the index up to date. It finds what changed by itself, so a missed event or a restart costs nothing. */
export async function indexSweep() {
  const { tenants, model } = await withSystem(async (tx) => ({
    tenants: await tx.q(`SELECT id FROM organizations WHERE deleted_at IS NULL AND status IN ('active','provisioning')`),
    model: (await tx.one(`SELECT primary_model FROM llm_routing_policies WHERE task_type = 'embedding'`))?.primary_model as string | undefined,
  }));
  if (!model) return 0;
  let n = 0;
  for (const t of tenants) for (const kind of ['resume', 'jd'] as const) {
    try { n += await withTrace(null, () => indexTenant(t.id, kind, kind === 'resume' ? `${model}|${NAME_RULES}` : model), 'background_job'); }
    catch (err: any) { log('warn', 'index_failed', { 'innoclique.tenant_id': t.id, kind, message: err.message }); }
  }
  return n;
}

// ---- Searching -----------------------------------------------------------------------------------------
/** Skills in a sentence, through the shared list and its other spellings. */
async function skillsIn(tx: Tx, text: string) {
  const low = ` ${text.toLowerCase().replace(/[,;:!?()]/g, ' ')} `;
  const spoken = Object.entries(SKILLS).flatMap(([name, s]) => [name, ...s.aliases]).filter((w) => low.includes(` ${w.toLowerCase()} `));
  return tx.q<{ id: string; name: string }>(
    `SELECT DISTINCT s.id, s.canonical_name::text AS name FROM skills_taxonomy s LEFT JOIN skill_aliases a ON a.skill_id = s.id WHERE s.canonical_name = ANY($1::text[]::citext[]) OR a.alias = ANY($1::text[]::citext[])`, [spoken]);
}

let canScanOn: boolean | undefined;
/**
 * Best matches first: everyone with the named skills, then whoever's text is closest in meaning. The index is shared
 * by all organizations and row security filters what it returns, so it is told to keep going until it has enough.
 */
export async function findSimilar(tx: Tx, kind: Kind, query: string, q: { vector: number[]; model: string }, limit = 8) {
  canScanOn ??= ((await tx.one(`SELECT extversion AS v FROM pg_extension WHERE extname = 'vector'`))?.v ?? '0').localeCompare('0.8', undefined, { numeric: true }) >= 0;
  if (canScanOn) await tx.q(`SELECT set_config('hnsw.iterative_scan', 'relaxed_order', true)`);
  const skills = await skillsIn(tx, query);
  const people = kind === 'resume';
  const rows = await tx.q(
    `WITH near AS (SELECT source_id, MAX(similarity) AS similarity FROM (SELECT source_id, 1 - (embedding <=> $1::vector) AS similarity FROM document_embeddings WHERE source_type = $2 AND metadata_json->>'model' = $3 ORDER BY embedding <=> $1::vector LIMIT 60) x GROUP BY source_id),
          skilled AS (SELECT l.entity_id, COUNT(*)::int AS n, array_agg(s.canonical_name::text) AS names FROM entity_skill_links l JOIN skills_taxonomy s ON s.id = l.skill_id WHERE l.entity_type = $4 AND l.skill_id = ANY($5::uuid[]) GROUP BY l.entity_id)
     SELECT e.id, ${people ? 'e.full_name AS title, e.current_location AS place, e.total_experience_yrs AS years, e.resume_summary AS about' : 'e.title, e.location AS place, e.status, left(e.jd_raw_text, 200) AS about'},
            COALESCE(skilled.names, '{}') AS skills, ROUND(COALESCE(near.similarity, 0)::numeric, 3) AS similarity
       FROM ${people ? 'candidates' : 'jobs'} e LEFT JOIN near ON near.source_id = e.id LEFT JOIN skilled ON skilled.entity_id = e.id
      WHERE e.deleted_at IS NULL ${people ? 'AND e.erased_at IS NULL' : ''} AND (skilled.n > 0 OR (near.similarity > 0.12 AND cardinality($5::uuid[]) = 0))
      ORDER BY COALESCE(skilled.n, 0) DESC, near.similarity DESC NULLS LAST, e.id LIMIT $6`,
    [JSON.stringify(q.vector), kind, q.model, people ? 'candidate' : 'job', skills.map((s) => s.id), limit]);
  return { skills: skills.map((s) => s.name), rows };
}

search.get('/copilot/search', staff(...HIRING), async (c) => {
  const p = z.object({ q: z.string().trim().min(2, 'Type at least two letters.').max(500), type: z.enum(['candidates', 'jobs']).default('candidates') }).parse(c.req.query());
  const question = withoutContacts(p.q);
  // Nothing but an address: there is no meaning to look for, and no model to ask.
  if (!question) return c.json({ skills: [], rows: [] });
  const { vectors: [vector], model } = await embed(actor(c).tenantId, [question]);
  return c.json(await db(c, (tx) => findSimilar(tx, p.type === 'jobs' ? 'jd' : 'resume', p.q, { vector, model })));
});
