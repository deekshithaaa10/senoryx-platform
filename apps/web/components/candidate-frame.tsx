import type { ReactNode } from 'react';
import { Logo, ThemePicker } from './theme';

export const CandidateFrame = ({ children, action }: { children: ReactNode; action?: ReactNode }) => (
  <div className="min-h-dvh">
    <header className="flex h-[60px] items-center justify-between border-b bg-[var(--side)] px-4 sm:px-7"><Logo className="h-[22px]" /><div className="flex items-center gap-3"><ThemePicker />{action}</div></header>
    <main className="mx-auto max-w-4xl px-4 py-10 sm:px-7">{children}</main>
  </div>
);
