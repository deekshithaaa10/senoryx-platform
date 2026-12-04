'use client';
import { useState } from 'react';
import { mutate } from 'swr';
import { useMe } from '@/components/shell';
import { ThemePicker } from '@/components/theme';
import { Button, Card, Facts, Field, PageHead, useAction } from '@/components/ui';
import { patch } from '@/lib/api';

export default function Profile() {
  const me = useMe(), [name, setName] = useState(me.full_name), [phone, setPhone] = useState(me.phone_e164 ?? ''), { busy, run } = useAction();
  return (
    <>
      <PageHead title="Your profile" />
      <div className="max-w-2xl space-y-5">
        <Card title="Theme" sub="Saved in this browser."><ThemePicker full /></Card>
        <Card title="Your details"><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run(async () => { await patch('/me', { full_name: name, ...(phone ? { phone_e164: phone.replace(/[\s-]/g, '') } : {}) }); await mutate('/me'); }, 'Saved.'); }}><Field label="Name"><input className="input" required minLength={2} value={name} onChange={(e) => setName(e.target.value)} /></Field><Field label="Phone" hint="With the country code, like +91 98765 43210"><input className="input" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field><Button kind="primary" type="submit" busy={busy}>Save</Button></form></Card>
        <Card title="Account"><Facts rows={[['Email', me.email], ['Role', me.role_label], ['Organization', me.organization]]} /></Card>
      </div>
    </>
  );
}
