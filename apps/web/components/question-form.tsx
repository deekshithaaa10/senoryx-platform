'use client';
import { useState } from 'react';
import { patch, post } from '@/lib/api';
import { label } from '@/lib/format';
import { Button, Field, Modal, Tags, useAction } from './ui';

export const TYPES = ['standard', 'technical', 'behavioral', 'coding', 'system_design', 'custom'];

/** Used for questions inside a round and, with `bank`, for the shared question bank. */
export function QuestionForm({ path, question: q, bank, onClose, onSaved }: { path: string; question?: any; bank?: boolean; onClose: () => void; onSaved: () => void }) {
  const [f, set] = useState({ question_type: q?.question_type ?? 'technical', question_text: q?.question_text ?? '', sample_answer: q?.sample_answer ?? '', scoring_rubric: q?.scoring_rubric ?? '', difficulty: q?.difficulty ?? 'medium', skill_tags: (q?.skill_tags ?? []) as string[] });
  const { busy, run } = useAction(), suggested = q?.review_status === 'suggested';
  const save = () => run(async () => {
    const { difficulty, skill_tags, ...rest } = f, data = bank ? f : suggested ? { ...rest, review_status: 'accepted' } : rest;
    await (q ? patch(path, data) : post(path, data)); onSaved();
  }, 'Question saved.');
  return (
    <Modal title={q ? 'Edit question' : 'Write a question'} onClose={onClose} onSubmit={save} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" busy={busy}>{suggested ? 'Save and accept' : 'Save question'}</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Question" className="sm:col-span-2"><textarea className="input" required minLength={5} rows={3} value={f.question_text} onChange={(e) => set({ ...f, question_text: e.target.value })} /></Field>
        <Field label="What a good answer covers" className="sm:col-span-2"><textarea className="input" required={bank} rows={3} value={f.sample_answer} onChange={(e) => set({ ...f, sample_answer: e.target.value })} /></Field>
        <Field label="How to score it (optional)" className="sm:col-span-2"><textarea className="input" rows={2} value={f.scoring_rubric} onChange={(e) => set({ ...f, scoring_rubric: e.target.value })} /></Field>
        <Field label="Type"><select className="input" value={f.question_type} onChange={(e) => set({ ...f, question_type: e.target.value })}>{TYPES.map((t) => <option key={t} value={t}>{label(t)}</option>)}</select></Field>
        {bank && <Field label="Difficulty"><select className="input" value={f.difficulty} onChange={(e) => set({ ...f, difficulty: e.target.value })}>{['easy', 'medium', 'hard'].map((t) => <option key={t} value={t}>{label(t)}</option>)}</select></Field>}
        {bank && <Field label="Skills it tests" className="sm:col-span-2" hint="Press Enter after each one."><Tags value={f.skill_tags} onChange={(v) => set({ ...f, skill_tags: v })} /></Field>}
      </div>
    </Modal>
  );
}
