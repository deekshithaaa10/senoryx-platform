import { z } from 'zod';
import type { Tx } from '../../packages/server-kit/db.ts';
import { AppError, notFound } from '../../packages/server-kit/errors.ts';
import { csv } from '../../packages/server-kit/files.ts';
import { HIRING, INTERVIEWERS, actor, body, db, id, service, staff, type Actor, type Ctx } from '../../packages/server-kit/http.ts';
import { alert, audit, emit, queueTask } from '../../packages/server-kit/records.ts';

export const queue = service();
const team = staff('org_admin', 'recruiter', 'internal_interviewer');
const hiring = staff(...HIRING);

// Interviewers see shared and interviewer tasks; recruiters also see recruiter tasks; admins see everything.
const teamsOf = (a: Actor) => (a.role === 'org_admin' ? ['recruiter', 'interviewer', 'org_admin', 'shared'] : a.role === 'recruiter' ? ['recruiter', 'interviewer', 'shared'] : ['interviewer', 'shared']);

queue.get('/work-queue', team, async (c) => {
  const a = actor(c);
  const view = c.req.query('view') ?? 'open';
  return c.json(await db(c, (tx) => tx.q(
    `SELECT t.*, u.full_name AS owner, d.full_name AS completed_by_name, i.interviewer_user_id,
            (SELECT json_agg(json_build_object('type', e.event_type, 'actor', x.full_name, 'to', y.full_name, 'note', e.note, 'at', e.created_at) ORDER BY e.created_at DESC)
               FROM work_queue_events e LEFT JOIN users x ON x.id = e.actor_user_id LEFT JOIN users y ON y.id = e.to_user_id WHERE e.task_id = t.id) AS events
       FROM work_queue_tasks t LEFT JOIN users u ON u.id = t.claimed_by_user_id LEFT JOIN users d ON d.id = t.completed_by LEFT JOIN interviews i ON i.id = t.interview_id
      WHERE (t.queue_team = ANY($1::text[]) OR t.claimed_by_user_id = $2)
        AND (($3 = 'open' AND t.status IN ('open','claimed')) OR ($3 = 'mine' AND t.status = 'claimed' AND t.claimed_by_user_id = $2) OR ($3 = 'completed' AND t.status = 'completed'))
      ORDER BY CASE WHEN $3 = 'completed' THEN t.completed_at END DESC, t.due_at NULLS LAST LIMIT 200`, [teamsOf(a), a.id, view])));
});

const findMember = (tx: Tx, userId: string) => tx.one(
  `SELECT u.id, u.full_name, m.role FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE m.user_id = $1 AND m.status = 'active' AND m.role IN ('org_admin','recruiter','internal_interviewer') LIMIT 1`, [userId]);

queue.post('/work-queue', hiring, async (c) => {
  const b = await body(c, z.object({
    title: z.string().trim().min(3).max(200), detail: z.string().trim().max(2000).default(''), team: z.enum(['recruiter', 'interviewer', 'org_admin', 'shared']).optional(), due_hours: z.number().int().min(1).max(720).default(24),
    /** The exact time it is due, instead of a number of hours. */
    due_at: z.iso.datetime({ offset: true }).optional(),
    /** Gives the new task to a teammate straight away. */
    assign_to: z.uuid('Choose a teammate.').optional(),
  }));
  const a = actor(c), hours = b.due_at ? (new Date(b.due_at).getTime() - Date.now()) / 3_600_000 : b.due_hours;
  if (hours <= 0 || hours > 720) throw new AppError('INC_SYS_001', 'Choose a due time within the next 30 days.');
  return c.json(await db(c, async (tx) => {
    const to = b.assign_to ? await findMember(tx, b.assign_to) : null;
    if (b.assign_to && !to) throw new AppError('INC_SYS_001', 'Choose an active teammate who works with tasks.');
    // If an interviewer puts it back, other interviewers should see it. Their queue does not show recruiter tasks.
    const t = await queueTask(tx, a.tenantId, { category: 'access_review', title: b.title, detail: b.detail, team: b.team ?? (to?.role === 'internal_interviewer' ? 'interviewer' : 'recruiter'), dueHours: hours, ownerId: to?.id, actorId: a.id });
    // Counting in hours can be a moment off, and "5:00 pm" must not turn into 4:59.
    if (b.due_at) Object.assign(t, await tx.one('UPDATE work_queue_tasks SET due_at = $2 WHERE id = $1 RETURNING due_at', [t.id, b.due_at]));
    if (!to || to.id === a.id) {
      await audit(tx, a, { type: 'work_queue', id: t.id, action: 'created', summary: `Added the task "${b.title}"` });
      return t;
    }
    await record(tx, a, t, 'handed_off', `Added the task "${b.title}" for ${to.full_name}`, { to: to.id });
    await alert(tx, a.tenantId, { users: [to.id] }, { title: `${a.name} gave you a task`, detail: b.title, type: 'work_queue', id: t.id });
    return t;
  }), 201);
});

/** The version the person was looking at. If the task changed since, they are asked to reload instead of acting on old facts. */
const seen = { version: z.number().int().positive().optional() };

/** The check and the change are one statement, so two people can never both claim a task. */
queue.post('/work-queue/:id/claim', team, async (c) => {
  const { version } = await body(c, z.object(seen));
  const a = actor(c);
  return c.json(await db(c, async (tx) => {
    const t = await tx.one(
      `UPDATE work_queue_tasks SET status = 'claimed', claimed_by_user_id = $2, claimed_at = NOW(), version = version + 1, updated_at = NOW()
        WHERE id = $1 AND status = 'open' AND queue_team = ANY($3::text[]) AND ($4::int IS NULL OR version = $4) RETURNING *`, [id(c), a.id, teamsOf(a), version ?? null]);
    if (!t) {
      const now = await tx.one('SELECT t.status, u.full_name FROM work_queue_tasks t LEFT JOIN users u ON u.id = t.claimed_by_user_id WHERE t.id = $1 AND t.queue_team = ANY($2::text[])', [id(c), teamsOf(a)]);
      if (!now) throw notFound('Task');
      if (now.status === 'open') throw new AppError('INC_QUEUE_002', 'This task just changed. Look at it again, then take it.');
      throw new AppError('INC_QUEUE_001', now.status === 'claimed' ? `${now.full_name ?? 'Someone else'} has already taken this task.` : 'This task is already done.');
    }
    await record(tx, a, t, 'claimed', `Took the task "${t.title}"`);
    await emit(tx, a.tenantId, 'work_queue', t.id, 'queue.task_claimed', { by: a.name });
    return t;
  }));
});

async function record(tx: Tx, a: Actor, t: any, type: string, summary: string, extra: { to?: string; note?: string } = {}) {
  await tx.q('INSERT INTO work_queue_events (tenant_id, task_id, event_type, actor_user_id, from_user_id, to_user_id, note) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [a.tenantId, t.id, type, a.id, type === 'handed_off' ? a.id : null, extra.to ?? null, extra.note || null]);
  await audit(tx, a, { type: 'work_queue', id: t.id, action: type, summary });
}

async function owned(tx: Tx, c: Ctx, version?: number) {
  const t = await tx.one('SELECT * FROM work_queue_tasks WHERE id = $1 FOR UPDATE', [id(c)]);
  if (!t) throw notFound('Task');
  if (t.status === 'completed') throw new AppError('INC_QUEUE_001', 'This task is already done.');
  if (t.status !== 'claimed' || t.claimed_by_user_id !== actor(c).id) throw new AppError('INC_QUEUE_003');
  if (version && version !== t.version) throw new AppError('INC_QUEUE_002', 'This task just changed. Look at it again first.');
  return t;
}

queue.post('/work-queue/:id/release', team, async (c) => {
  const { version } = await body(c, z.object(seen));
  await db(c, async (tx) => {
    const t = await owned(tx, c, version);
    await tx.q(`UPDATE work_queue_tasks SET status = 'open', claimed_by_user_id = NULL, claimed_at = NULL, version = version + 1, updated_at = NOW() WHERE id = $1`, [t.id]);
    await record(tx, actor(c), t, 'released', `Put the task "${t.title}" back in the queue`);
  });
  return c.json({ ok: true });
});

queue.post('/work-queue/:id/handoff', team, async (c) => {
  const b = await body(c, z.object({ to_user_id: z.uuid('Choose a teammate.'), note: z.string().trim().min(3, 'Add a short note for them.').max(1000), ...seen }));
  const a = actor(c);
  await db(c, async (tx) => {
    const t = await owned(tx, c, b.version);
    const to = await findMember(tx, b.to_user_id);
    if (!to || to.id === a.id) throw new AppError('INC_SYS_001', 'Choose another active teammate.');
    await tx.q(`UPDATE work_queue_tasks SET claimed_by_user_id = $2, claimed_at = NOW(), version = version + 1, updated_at = NOW() WHERE id = $1`, [t.id, to.id]);
    await record(tx, a, t, 'handed_off', `Handed "${t.title}" to ${to.full_name}`, { to: to.id, note: b.note });
    await alert(tx, a.tenantId, { users: [to.id] }, { title: `${a.name} handed you a task`, detail: `${t.title}. "${b.note}"`, type: 'work_queue', id: t.id });
    await emit(tx, a.tenantId, 'work_queue', t.id, 'queue.task_handed_off', { to: to.full_name });
  });
  return c.json({ ok: true });
});

queue.post('/work-queue/:id/complete', team, async (c) => {
  const b = await body(c, z.object({ note: z.string().trim().max(1000).default(''), ...seen }));
  await db(c, async (tx) => {
    const t = await owned(tx, c, b.version);
    await tx.q(`UPDATE work_queue_tasks SET status = 'completed', completed_by = $2, completed_at = NOW(), version = version + 1, updated_at = NOW() WHERE id = $1`, [t.id, actor(c).id]);
    await record(tx, actor(c), t, 'completed', `Finished the task "${t.title}"`, { note: b.note });
  });
  return c.json({ ok: true });
});

// ---- Weekly availability ------------------------------------------------------------
const interviewer = staff(...INTERVIEWERS);
queue.get('/availability', interviewer, async (c) => c.json(await db(c, (tx) => tx.q(
  'SELECT id, day_of_week, start_time, end_time, timezone FROM availability_windows WHERE user_id = $1 AND is_active ORDER BY (day_of_week + 6) % 7, start_time', [actor(c).id]))));

queue.post('/availability', interviewer, async (c) => {
  const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 09:30.');
  const b = await body(c, z.object({ days: z.array(z.number().int().min(0).max(6)).min(1, 'Choose at least one day.'), start_time: time, end_time: time }).refine((v) => v.end_time > v.start_time, 'The end time must be after the start time.'));
  const a = actor(c);
  await db(c, async (tx) => {
    for (const d of new Set(b.days)) {
      const clash = await tx.one('SELECT 1 AS x FROM availability_windows WHERE user_id = $1 AND is_active AND day_of_week = $2 AND start_time < $4::time AND end_time > $3::time', [a.id, d, b.start_time, b.end_time]);
      if (clash) throw new AppError('INC_SYS_001', `This overlaps a time you already have on ${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d]}.`, undefined, 409);
      const w = (await tx.one('INSERT INTO availability_windows (tenant_id, user_id, day_of_week, start_time, end_time) VALUES ($1,$2,$3,$4,$5) RETURNING id', [a.tenantId, a.id, d, b.start_time, b.end_time]))!;
      await audit(tx, a, { type: 'availability', id: w.id, action: 'created', summary: `Available ${['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'][d]} ${b.start_time} to ${b.end_time}` });
    }
  });
  return c.json({ ok: true }, 201);
});
queue.delete('/availability/:id', interviewer, async (c) => {
  await db(c, async (tx) => {
    const w = await tx.one('DELETE FROM availability_windows WHERE id = $1 AND user_id = $2 RETURNING id', [id(c), actor(c).id]);
    if (!w) throw notFound('Time');
    await audit(tx, actor(c), { type: 'availability', id: w.id, action: 'removed', summary: 'Removed a weekly available time' });
  });
  return c.json({ ok: true });
});

// ---- Timelines and activity history ------------------------------------------------------
const LINE = 'SELECT id, entity_type, entity_id, action, summary_text, actor_name, actor_role, source, created_at FROM entity_audit_logs';

/** A job's or candidate's timeline also includes what happened to its interviews and feedback. */
queue.get('/timeline/:type/:id', hiring, async (c) => {
  const type = z.enum(['job', 'candidate', 'interview', 'report', 'work_queue']).parse(c.req.param('type'));
  const col = type === 'job' ? 'job_id' : type === 'candidate' ? 'candidate_id' : null;
  return c.json(await db(c, (tx) => tx.q(
    `${LINE} WHERE (entity_type = $1 AND entity_id = $2)
      ${col ? `OR entity_id IN (SELECT id FROM interviews WHERE ${col} = $2 UNION SELECT id FROM scorecards WHERE ${col} = $2)` : ''}
      ${type === 'report' ? 'OR entity_id = (SELECT interview_id FROM scorecards WHERE id = $2)' : ''} ORDER BY created_at DESC LIMIT 100`, [type, id(c)])));
});

queue.get('/activity', hiring, async (c) => {
  const { actor: who = '', type = '', before = '' } = c.req.query();
  return c.json(await db(c, async (tx) => ({
    rows: await tx.q(`${LINE} WHERE ($1 = '' OR actor_name = $1) AND ($2 = '' OR entity_type = $2) AND ($3 = '' OR created_at < NULLIF($3, '')::timestamptz) ORDER BY created_at DESC LIMIT 50`, [who, type, before]),
    actors: (await tx.q('SELECT DISTINCT actor_name FROM entity_audit_logs ORDER BY 1')).map((r) => r.actor_name),
    types: (await tx.q('SELECT DISTINCT entity_type FROM entity_audit_logs ORDER BY 1')).map((r) => r.entity_type),
  })));
});
queue.get('/activity/export', staff('org_admin'), async (c) => {
  const rows = await db(c, async (tx) => {
    const out = await tx.q(`${LINE} ORDER BY created_at DESC LIMIT 20000`);
    await audit(tx, actor(c), { type: 'compliance', id: actor(c).tenantId, action: 'exported', summary: 'Exported the activity history' });
    return out;
  });
  return c.body('﻿' + csv(['Time', 'Person', 'Role', 'Area', 'What happened', 'Source'], rows.map((r) => [r.created_at, r.actor_name, r.actor_role, r.entity_type, r.summary_text, r.source])), 200,
    { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="activity.csv"' });
});

/** Quick search for the command bar. */
queue.get('/search', hiring, async (c) => {
  const q = (c.req.query('q') ?? '').trim();
  if (q.length < 2) return c.json([]);
  return c.json(await db(c, (tx) => tx.q(
    `(SELECT 'candidate' AS type, id, full_name AS title, email::text AS detail FROM candidates WHERE deleted_at IS NULL AND erased_at IS NULL AND (full_name ILIKE '%' || $1 || '%' OR email::text ILIKE '%' || $1 || '%') ORDER BY full_name LIMIT 6)
     UNION ALL (SELECT 'job', id, title, COALESCE(department, '') FROM jobs WHERE deleted_at IS NULL AND title ILIKE '%' || $1 || '%' ORDER BY title LIMIT 5)
     UNION ALL (SELECT 'interview', i.id, c.full_name || ', ' || COALESCE(r.title, j.title), i.status || ' · ' || to_char(i.scheduled_start_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH24:MI') FROM interviews i JOIN candidates c ON c.id = i.candidate_id JOIN jobs j ON j.id = i.job_id LEFT JOIN job_rounds r ON r.id = i.round_id
        WHERE c.full_name ILIKE '%' || $1 || '%' AND i.status IN ('scheduled','in_progress','completed') ORDER BY i.scheduled_start_at DESC LIMIT 4)`, [q])));
});
