'use client';
import { Card, Empty, Load, Metric, Metrics, PageHead, Status } from '@/components/ui';
import { useApi } from '@/lib/api';
import { date, inr } from '@/lib/format';

export default function Earnings() {
  const data = useApi('/experts/me/payouts');
  return (
    <>
      <PageHead title="Earnings" sub="You are paid for each interview once you send your feedback. 10% tax (TDS) is taken off." />
      <Load from={data}>{(d) => <><Metrics><Metric label="On the way" value={inr(d.totals.processing)} /><Metric label="Paid so far" value={inr(d.totals.paid)} /><Metric label="Interviews" value={d.totals.interviews} /></Metrics>
        <Card flush title="Payments">{d.rows.length ? <table className="table"><thead><tr><th>Invoice</th><th>Date</th><th>Fee</th><th>Tax</th><th>You get</th><th>Status</th></tr></thead><tbody>{d.rows.map((p: any) => <tr key={p.id}><td><b className="font-semibold">{p.invoice_number}</b><div className="text-[.84rem] text-dim">{p.job}</div></td><td>{date(p.created_at)}</td><td className="num">{inr(p.amount_inr)}</td><td className="num">{inr(p.tds_inr)}</td><td className="num font-semibold">{inr(p.net_payable_inr)}</td><td><Status v={p.status} /></td></tr>)}</tbody></table> : <Empty title="No payments yet" text="Your first one shows here after an interview." />}</Card></>}</Load>
    </>
  );
}
