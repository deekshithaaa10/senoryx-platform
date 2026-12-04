'use client';
import { Card, Empty, Load, Metric, Metrics, PageHead, Status } from '@/components/ui';
import { useApi } from '@/lib/api';
import { inr, label } from '@/lib/format';

const JOB: Record<string, string> = { send_notification: 'Send a message', deliver_ats_webhook: 'Send a webhook' };
export default function Platform() {
  const data = useApi('/platform/overview', 15_000);
  return <><PageHead title="Overview" sub="All customer organizations together. You cannot see their candidates." /><Load from={data}>{(d) => <>
    <Metrics><Metric label="Organizations" value={d.organizations} note={`${d.users} people`} href="/platform/organizations" /><Metric label="Interviews this month" value={d.interviews} note={`of ${d.quota} allowed`} /><Metric label="Experts to approve" value={d.experts_waiting} href="/platform/experts" /><Metric label="Waiting for payment" value={inr(d.unpaid)} href="/platform/billing" /></Metrics>
    <Card flush title="Background work, last 7 days" sub={d.failed_jobs ? `${d.failed_jobs} gave up after several tries.` : 'Nothing has failed.'}>{d.background.length ? <table className="table"><thead><tr><th>Work</th><th>Result</th><th>How many</th></tr></thead><tbody>{d.background.map((b: any) => <tr key={b.job_type + b.status}><td>{JOB[b.job_type] ?? label(b.job_type)}</td><td><Status v={b.status} /></td><td className="num">{b.n}</td></tr>)}</tbody></table> : <Empty title="Nothing has run yet" />}</Card>
  </>}</Load></>;
}
