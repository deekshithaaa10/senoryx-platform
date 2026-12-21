import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// There is no browser test runner, so these read the layout's source: the class list of each part of Frame.
const src = readFileSync(new URL('../apps/web/components/shell.tsx', import.meta.url), 'utf8');
const frame = src.slice(src.indexOf('function Frame'), src.indexOf('function CommandBar'));
/** The class text of the first element in Frame whose opening tag matches. */
const classesOf = (tag: RegExp) => {
  const m = frame.match(tag);
  assert.ok(m, `not found: ${tag}`);
  const open = frame.slice(m.index!, frame.indexOf('>', m.index! + m[0].length));
  const cls = open.match(/className=(?:"([^"]*)"|\{`([^`]*)`\})/);
  assert.ok(cls, `no className on ${m[0]}`);
  return (cls[1] ?? cls[2]).replace(/\$\{[^}]*\}/g, ' ').split(/\s+/).filter(Boolean); // the fixed classes, without `${...}` parts
};
const parts = {
  wrapper: /<div className="min-h-dvh/,
  overlay: /<div className="fixed inset-0 z-30 bg-black\/50/,
  menu: /<aside /,
  topBar: /<header /,
  main: /<main /,
};

test('C3.AC-1 printing hides the menu, top bar, overlay and Copilot, and the page uses the full width', () => {
  for (const p of ['overlay', 'menu', 'topBar'] as const) assert.ok(classesOf(parts[p]).includes('print:hidden'), `${p} is printed`);
  assert.match(frame, /<div className="print:hidden">\s*<Copilot /, 'the Copilot panel is printed');
  assert.ok(classesOf(parts.wrapper).includes('print:pl-0'), 'the menu gap is printed');
  for (const c of ['print:max-w-none', 'print:p-0']) assert.ok(classesOf(parts.main).includes(c), `main lacks ${c}`);
});

test('C3.AC-2 the screen layout keeps every class it had', () => {
  const before = {
    wrapper: 'min-h-dvh lg:pl-[248px]',
    overlay: 'fixed inset-0 z-30 bg-black/50 lg:hidden',
    menu: 'fixed inset-y-0 left-0 z-40 flex w-[248px] flex-col border-r bg-[var(--side)] transition-transform lg:visible lg:translate-x-0',
    topBar: 'sticky top-0 z-20 flex h-[60px] items-center gap-3 border-b bg-[color-mix(in_srgb,var(--bg)_88%,transparent)] px-4 backdrop-blur sm:px-7',
    main: 'mx-auto max-w-[1240px] px-4 pb-16 pt-6 sm:px-7',
  };
  for (const [p, cls] of Object.entries(before)) {
    const now = classesOf(parts[p as keyof typeof parts]);
    for (const c of cls.split(' ')) assert.ok(now.includes(c), `${p} lost ${c}`);
    assert.ok(now.filter((c) => !cls.split(' ').includes(c)).every((c) => c.startsWith('print:')), `${p} gained a screen class`);
  }
  assert.match(frame, /\{copilot && /, 'Copilot still opens on screen');
});
