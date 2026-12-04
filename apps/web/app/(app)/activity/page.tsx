'use client';
import { Download } from 'lucide-react';
import { useState } from 'react';
import { useMe } from '@/components/shell';
import { ActivityList, Button, Card, Empty, Filters, Load, PageHead, Pick, useAction, useParam } from '@/components/ui';
import { api, useApi } from '@/lib/api';
import { label } from '@/lib/format';

export default function ActivityPage() {
  const me = useMe(), [who, setWho] = useParam('who'), [type, setType] = useParam('type'), path = `/activity?actor=${encodeURIComponent(who)}&type=${type}`, data = useApi(path);
  const [more, setMore] = useState<{ path: string; rows: any[]; end: boolean }>({ path: '', rows: [], end: false }), { busy, run } = useAction(), extra = more.path === path ? more : { path, rows: [], end: false };
  return (
    <>
      <PageHead title="Activity history" sub="Who did what, and when. Nothing here can be changed or deleted.">{me.role === 'org_admin' && <a className="btn" href="/api/activity/export"><Download size={16} />Download</a>}</PageHead>
      <Load from={data}>{(d) => { const rows = [...d.rows, ...extra.rows.filter((x) => !d.rows.some((y: any) => y.id === x.id))]; return (
        <>
          <Filters><Pick label="Person" value={who} onChange={setWho} options={[['', 'Everyone'], ...d.actors.map((a: string) => [a, a])]} /><Pick label="Area" value={type} onChange={setType} options={[['', 'Everything'], ...d.types.map((t: string) => [t, label(t)])]} /></Filters>
          <Card>{rows.length ? <ActivityList rows={rows} /> : <Empty title="Nothing matches" />}</Card>
          {rows.length >= 50 && !extra.end && <Button className="mt-4" busy={busy} onClick={() => run(async () => { const r = await api(`${path}&before=${encodeURIComponent(rows.at(-1).created_at)}`); setMore({ path, rows: [...extra.rows, ...r.rows], end: r.rows.length < 50 }); })}>Show older</Button>}
        </>
      ); }}</Load>
    </>
  );
}
