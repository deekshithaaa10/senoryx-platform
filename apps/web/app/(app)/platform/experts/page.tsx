'use client';
import { FileText } from 'lucide-react';
import { useState } from 'react';
import { Avatar, Button, Card, Confirm, Empty, Field, Load, Modal, PageHead, Skills, Status, useAction } from '@/components/ui';
import { patch, post, useApi } from '@/lib/api';
import { date, inr, label } from '@/lib/format';

export default function Experts() {
  const data = useApi('/platform/experts'), [rate, setRate] = useState<any>(null), [pay, setPay] = useState<any>(null), { busy, run } = useAction();
  const save = (id: string, b: any, t: string) => run(async () => { await patch(`/platform/experts/${id}`, b); setRate(null); data.mutate(); }, t);
  return (
    <>
      <PageHead title="Experts" sub="People outside your customers’ teams who take interviews for a fee." />
      <Load from={data}>{(d) => <div className="space-y-5">
        {d.experts.length ? d.experts.map((e: any) => <Card key={e.id}><div className="flex flex-wrap items-start justify-between gap-4"><div className="flex min-w-0 gap-3.5"><Avatar name={e.full_name} size={42} /><div><h2 className="flex flex-wrap items-center gap-2.5">{e.full_name}<Status v={e.approval_status} /></h2><p className="text-muted">{e.headline ?? 'Has not filled in a profile yet'}</p><p className="text-[.86rem] text-dim">{[e.email, e.years_experience != null && `${e.years_experience} years`, `${inr(e.payout_rate_inr)} an interview`].filter(Boolean).join(' · ')}</p></div></div>
          <div className="flex flex-wrap gap-2"><Button size="sm" onClick={() => setRate({ ...e })}>Change fee</Button>{e.approval_status === 'in_review' && <><Button size="sm" disabled={busy} onClick={() => save(e.id, { approval_status: 'rejected' }, 'Sent back to the expert.')}>Do not approve</Button><Button size="sm" kind="primary" disabled={busy} onClick={() => save(e.id, { approval_status: 'approved' }, `${e.full_name} can now interview.`)}>Approve</Button></>}{e.approval_status === 'approved' && <Button size="sm" disabled={busy} onClick={() => save(e.id, { approval_status: 'suspended' }, 'Paused.')}>Pause</Button>}{e.approval_status === 'suspended' && <Button size="sm" disabled={busy} onClick={() => save(e.id, { approval_status: 'approved' }, 'Approved again.')}>Approve again</Button>}</div></div>
          {(e.primary_skills?.length > 0 || e.documents.length > 0) && <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t pt-4"><Skills list={e.primary_skills} /><span className="flex flex-wrap gap-4">{e.documents.map((x: any) => <a key={x.id} className="flex items-center gap-1.5 text-[.9rem] text-link" href={`/api/platform/kyc/${x.id}`}><FileText size={15} />{label(x.type)}</a>)}</span></div>}
        </Card>) : <div className="card"><Empty title="No experts yet" text="Customers invite them from their team settings." /></div>}
        <Card flush title="Payments to experts">{d.payouts.length ? <table className="table"><thead><tr><th>Invoice</th><th>Expert</th><th>Date</th><th>Fee</th><th>Tax (TDS)</th><th>To pay</th><th>Status</th><th></th></tr></thead><tbody>{d.payouts.map((p: any) => <tr key={p.id}><td className="font-semibold">{p.invoice_number}</td><td>{p.full_name}</td><td>{date(p.created_at)}</td><td className="num">{inr(p.amount_inr)}</td><td className="num">{inr(p.tds_inr)}</td><td className="num font-semibold">{inr(p.net_payable_inr)}</td><td><Status v={p.status} /></td><td className="text-right">{p.status === 'processing' && <Button size="sm" onClick={() => setPay(p)}>Mark as paid</Button>}</td></tr>)}</tbody></table> : <Empty title="No payments yet" />}</Card>
      </div>}</Load>
      {rate && <Modal title={`Fee for ${rate.full_name}`} onClose={() => setRate(null)} onSubmit={() => save(rate.id, { payout_rate_inr: Number(rate.payout_rate_inr) }, 'Fee changed.')} footer={<><Button onClick={() => setRate(null)}>Cancel</Button><Button kind="primary" type="submit" busy={busy}>Save</Button></>}><Field label="Rupees an interview" hint="Used for interviews from now on."><input className="input" type="number" required min={0} max={100000} value={rate.payout_rate_inr} onChange={(x) => setRate({ ...rate, payout_rate_inr: x.target.value })} /></Field></Modal>}
      {pay && <Confirm busy={busy} title={`Mark ${pay.invoice_number} as paid?`} text={`This records that ${pay.full_name} received ${inr(pay.net_payable_inr)}. It does not send any money.`} action="Mark as paid" onClose={() => setPay(null)} onYes={() => run(async () => { await post(`/platform/payouts/${pay.id}/mark-paid`); setPay(null); data.mutate(); }, 'Marked as paid.')} />}
    </>
  );
}
