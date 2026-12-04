'use client';
/** One field for the whole code, so paste, autofill and screen readers all work. */
export function CodeInput({ value, onChange, onDone, devCode }: { value: string; onChange: (v: string) => void; onDone: (v: string) => void; devCode?: string }) {
  const set = (raw: string) => { const v = raw.replace(/\D/g, '').slice(0, 6); onChange(v); if (v.length === 6 && v !== value) onDone(v); };
  return (
    <>
      <input aria-label="6-digit code" className="input !min-h-14 text-center font-mono !text-[1.5rem] tracking-[.4em]" inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={7} value={value} onChange={(e) => set(e.target.value)} placeholder="000000" />
      {devCode && <p className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-dashed border-line2 px-3 py-2 text-[.88rem] text-muted">Running on this computer, so no email is sent.<button type="button" className="font-mono font-semibold text-link" onClick={() => set(devCode)}>Use {devCode}</button></p>}
    </>
  );
}
