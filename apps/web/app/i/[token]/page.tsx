'use client';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { CodeInput } from '@/components/code';
import { CandidateFrame } from '@/components/candidate-frame';
import { Button, Facts, Load, useAction } from '@/components/ui';
import { post, useApi } from '@/lib/api';
import { when } from '@/lib/format';

/** The private link from an invitation. The code goes to the email on file, so a forwarded link is not enough. */
export default function Invitation() {
  const { token } = useParams<{ token: string }>(), router = useRouter(), data = useApi(`/candidate-auth/${token}`), { busy, run } = useAction();
  const [sent, setSent] = useState<{ devCode?: string } | null>(null), [code, setCode] = useState('');
  const send = () => run(async () => { setSent(await post(`/candidate-auth/${token}/send`)); setCode(''); });
  const verify = (v = code) => run(async () => { await post(`/candidate-auth/${token}/verify`, { code: v }); router.replace('/candidate'); });
  return (
    <CandidateFrame>
      <div className="mx-auto max-w-md"><Load from={data}>{(d) => (
        <>
          <h1>Hello {d.first_name}, you are invited to an interview</h1>
          <div className="card my-6 p-5"><Facts rows={[['Job', <b key="j">{d.job}</b>], ['Company', d.organization], ['When', `${when(d.starts_at)} (India time)`], ['Length', `${Math.round((+new Date(d.ends_at) - +new Date(d.starts_at)) / 60000)} minutes`]]} /></div>
          {!sent ? <><p className="mb-4 text-muted">To keep your details private, we will send a 6-digit code to <b className="text-fg">{d.email}</b>.</p><Button kind="primary" busy={busy} className="w-full" onClick={send}>Send me the code</Button></> : (
            <form onSubmit={(e) => { e.preventDefault(); verify(); }}><p className="mb-3 text-muted">Enter the code we sent to <b className="text-fg">{d.email}</b>.</p><CodeInput value={code} onChange={setCode} onDone={verify} devCode={sent.devCode} /><Button kind="primary" type="submit" busy={busy} disabled={code.length < 6} className="mt-4 w-full">Continue</Button><Button kind="ghost" size="sm" className="mt-3" disabled={busy} onClick={send}>Send a new code</Button></form>
          )}
        </>
      )}</Load></div>
    </CandidateFrame>
  );
}
