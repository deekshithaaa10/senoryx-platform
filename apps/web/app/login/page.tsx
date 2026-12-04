'use client';
import { ArrowRight, Mail } from 'lucide-react';
import { useEffect, useState } from 'react';
import { CodeInput } from '@/components/code';
import { Logo, ThemePicker } from '@/components/theme';
import { Avatar, Button, Field, useAction } from '@/components/ui';
import { post, useApi } from '@/lib/api';

export default function Login() {
  const [email, setEmail] = useState(''), [step, setStep] = useState<'email' | 'code'>('email'), [code, setCode] = useState(''), [devCode, setDev] = useState<string>();
  const { busy, run } = useAction();
  const demo = useApi<any[]>('/auth/demo-accounts');
  useEffect(() => { document.title = 'Sign in · Senoryx Hiring'; }, []);

  const send = (to = email) => run(async () => { const r = await post('/auth/otp/send', { email: to }); setEmail(to); setDev(r.devCode); setCode(''); setStep('code'); });
  const verify = (value = code) => run(async () => {
    await post('/auth/otp/verify', { email, code: value });
    const next = new URLSearchParams(location.search).get('next');
    location.assign(next && /^\/(?![\/\\])/.test(next) ? next : '/start'); // only ever return to a page on this site
  });

  return (
    <main className="grid min-h-dvh lg:grid-cols-[1.1fr_1fr]">
      <section className="relative hidden flex-col justify-between overflow-hidden bg-[#0a1022] p-12 text-[#eef3ff] lg:flex">
        <div aria-hidden className="absolute inset-0" style={{ background: 'radial-gradient(700px 480px at 85% 10%, rgba(42,134,240,.28), transparent 70%), radial-gradient(620px 460px at 10% 95%, rgba(139,227,111,.14), transparent 70%)' }} />
        <img src="/brand/senoryx-wordmark-reverse.webp" alt="Senoryx" width={640} height={119} className="relative h-8 w-auto self-start" />
        <div className="relative max-w-xl">
          <p className="text-[3.1rem] font-[640] leading-[1.05] tracking-[-.03em]">Every interview,<br /><span className="headline">fair and on time.</span></p>
          <p className="mt-5 max-w-md text-[1.05rem] text-[#a9b4d3]">Set up the job, meet the candidates, record the evidence, and decide together.</p>
        </div>
        <p className="relative text-[.86rem] text-[#8b97bb]">Senoryx Hiring</p>
      </section>
      <section className="flex flex-col px-5 py-6 sm:px-10">
        <div className="flex items-center justify-between lg:justify-end"><span className="lg:hidden"><Logo /></span><ThemePicker /></div>
        <div className="mx-auto flex w-full max-w-[400px] flex-1 flex-col justify-center py-10">
          {step === 'email' ? (
            <form onSubmit={(e) => { e.preventDefault(); send(); }}>
              <h1>Sign in</h1><p className="mb-6 mt-1.5 text-muted">We will email you a 6-digit code. There is no password.</p>
              <Field label="Work email"><input className="input" type="email" required autoFocus autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" /></Field>
              <Button kind="primary" type="submit" busy={busy} className="mt-4 w-full">Send me a code<ArrowRight size={16} /></Button>
            </form>
          ) : (
            <form onSubmit={(e) => { e.preventDefault(); verify(); }}>
              <h1>Enter your code</h1><p className="mb-6 mt-1.5 text-muted">If <b className="text-fg">{email}</b> has an account, a code is on its way. It works for 10 minutes.</p>
              <CodeInput value={code} onChange={setCode} onDone={verify} devCode={devCode} />
              <Button kind="primary" type="submit" busy={busy} disabled={code.length < 6} className="mt-4 w-full">Sign in</Button>
              <div className="mt-3 flex justify-between"><Button kind="ghost" size="sm" onClick={() => setStep('email')}>Use another email</Button><Button kind="ghost" size="sm" disabled={busy} onClick={() => send()}><Mail size={15} />Send a new code</Button></div>
            </form>
          )}
          {step === 'email' && Boolean(demo.data?.length) && (
            <div className="mt-9 border-t pt-5">
              <h2>Try a sample account</h2><p className="mb-3 text-[.86rem] text-dim">Made-up people. This list only shows on your own computer.</p>
              <ul className="grid gap-1">{demo.data!.map((p) => (
                <li key={p.email}><button type="button" disabled={busy} onClick={() => send(p.email)} className="flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left hover:bg-panel2"><Avatar name={p.full_name} size={30} /><span className="min-w-0 flex-1 truncate"><b className="font-semibold">{p.full_name}</b><span className="text-dim"> · {p.role_label}, {p.organization}</span></span></button></li>
              ))}</ul>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
