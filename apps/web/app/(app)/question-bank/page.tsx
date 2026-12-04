'use client';
import { Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { QuestionForm, TYPES } from '@/components/question-form';
import { Badge, Button, Card, Empty, Filters, Load, PageHead, Pick, SearchBox, Skills, Switch, useAction, useParam } from '@/components/ui';
import { patch, useApi } from '@/lib/api';
import { label } from '@/lib/format';

export default function Bank() {
  const [search, setSearch] = useParam('search'), [type, setType] = useParam('type'), list = useApi<any[]>(`/question-bank?search=${encodeURIComponent(search)}&type=${type}`), [edit, setEdit] = useState<any>(null), { run } = useAction();
  return (
    <>
      <PageHead title="Question bank" sub="Good questions to reuse in any job."><Button kind="primary" onClick={() => setEdit({})}><Plus size={17} />Write a question</Button></PageHead>
      <Filters><SearchBox value={search} onChange={setSearch} placeholder="Search questions or skills" /><Pick label="Type" value={type} onChange={setType} options={[['', 'Any type'], ...TYPES.map((t) => [t, label(t)] as [string, string])]} /></Filters>
      <Load from={list}>{(rows) => rows.length ? <Card><ul className="divide-y">{rows.map((q) => (
        <li key={q.id} className={`flex gap-4 py-4 first:pt-0 last:pb-0 ${q.is_active ? '' : 'opacity-60'}`}>
          <div className="min-w-0 flex-1"><details><summary className="font-medium marker:text-dim">{q.question_text}</summary><p className="prose-text mt-2 text-[.92rem] text-muted">{q.sample_answer}{q.scoring_rubric && `\n\nHow to score: ${q.scoring_rubric}`}</p></details><div className="mt-2 flex flex-wrap items-center gap-1.5"><Badge t="info">{label(q.question_type)}</Badge><Badge>{label(q.difficulty)}</Badge><Skills list={q.skill_tags} max={5} /></div></div>
          {q.tenant_id ? <div className="flex shrink-0 items-start gap-2"><Switch on={q.is_active} label="Use this question" onChange={(v) => run(async () => { await patch(`/question-bank/${q.id}`, { is_active: v }); list.mutate(); }, v ? 'Back in use.' : 'Hidden from new rounds.')} /><Button kind="ghost" size="icon" className="-mt-1.5" aria-label="Edit question" onClick={() => setEdit(q)}><Pencil size={16} /></Button></div> : <span className="shrink-0 text-[.84rem] text-dim">From Senoryx</span>}
        </li>
      ))}</ul></Card> : <div className="card"><Empty title="No questions match" text="Try a different word, or write your own." /></div>}</Load>
      {edit && <QuestionForm bank path={edit.id ? `/question-bank/${edit.id}` : '/question-bank'} question={edit.id ? edit : undefined} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); list.mutate(); }} />}
    </>
  );
}
