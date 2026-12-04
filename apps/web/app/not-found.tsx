import Link from 'next/link';
export default function NotFound() {
  return <main className="grid min-h-dvh place-items-center p-6 text-center"><div><h1>This page does not exist</h1><p className="mt-2 text-muted">The link may be old, or the item was removed.</p><Link href="/start" className="btn btn-primary mt-5">Go to the start page</Link></div></main>;
}
