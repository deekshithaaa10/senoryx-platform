'use client';
import { Monitor, Moon, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';

// Runs before the page is drawn, so the right theme shows from the first moment.
export const themeScript = `(function(){try{var t=localStorage.getItem('theme')||'system',m=matchMedia('(prefers-color-scheme: dark)');
function a(){var v=localStorage.getItem('theme')||'system';var e=document.documentElement;e.classList.add('switching');e.dataset.theme=v==='system'?(m.matches?'dark':'light'):v;getComputedStyle(e).color;setTimeout(function(){e.classList.remove('switching')},60)}
a();m.addEventListener('change',a);addEventListener('storage',a);window.__applyTheme=a}catch(e){document.documentElement.dataset.theme='dark'}})()`;

const OPTIONS = [['light', 'Light', Sun], ['dark', 'Dark', Moon], ['system', 'Same as this device', Monitor]] as const;

export function ThemePicker({ full }: { full?: boolean }) {
  const [theme, set] = useState<string>('');
  useEffect(() => set(localStorage.getItem('theme') ?? 'system'), []);
  return (
    <div role="radiogroup" aria-label="Theme" className="inline-flex rounded-[10px] border border-line2 p-[3px]">
      {OPTIONS.map(([k, text, Icon]) => (
        <button key={k} type="button" role="radio" aria-checked={theme === k} aria-label={text} title={text}
          onClick={() => { localStorage.setItem('theme', k); set(k); (window as any).__applyTheme?.(); }}
          className={`flex items-center gap-2 rounded-[7px] text-[.86rem] font-medium ${full ? 'px-3 py-1.5' : 'p-1.5'} ${theme === k ? 'bg-panel2 text-fg' : 'text-dim hover:text-fg'}`}>
          <Icon size={16} />{full && text}
        </button>
      ))}
    </div>
  );
}

/** Both logo files are in the page; CSS shows the one that suits the theme. */
export const Logo = ({ className = 'h-6' }: { className?: string }) => (
  <>
    <img src="/brand/senoryx-wordmark.webp" alt="Senoryx" width={640} height={119} className={`${className} w-auto [[data-theme=dark]_&]:hidden`} />
    <img src="/brand/senoryx-wordmark-reverse.webp" alt="Senoryx" width={640} height={119} className={`${className} hidden w-auto [[data-theme=dark]_&]:block`} />
  </>
);
