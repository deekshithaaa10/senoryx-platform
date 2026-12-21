import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// There is no browser test runner, so these read the stylesheet's source.
const css = readFileSync(new URL('../apps/web/app/globals.css', import.meta.url), 'utf8');
/** The text inside the braces that start at `from`. */
const block = (from: number) => {
  const open = css.indexOf('{', from);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return css.slice(open + 1, i);
  }
  throw new Error('unbalanced braces');
};
const screenOnly = [...css.matchAll(/@media not print\s*\{/g)].map((m) => block(m.index!)).join('\n');
const outside = (text: string) => css.split(text).length - 1 - (screenOnly.split(text).length - 1);

test('C4.AC-1 printing in the dark theme uses the light colours', () => {
  assert.ok(screenOnly.includes("[data-theme='dark'] {"), 'the dark colours are not limited to the screen');
  assert.ok(screenOnly.includes("[data-theme='dark'] .input"), 'the dark input style is not limited to the screen');
  assert.equal(outside("[data-theme='dark']"), 0, 'a dark rule still applies on paper');
  assert.equal(css.split('--text: #0b1634').length - 1, 1, 'the light colours should be written once, in :root');
  assert.ok(block(css.indexOf(':root')).includes('--text: #0b1634'));
});

test('C4.AC-2 the dark theme on screen is unchanged', () => {
  const dark = [
    'color-scheme: dark;',
    '--bg: #0a1022; --side: #0d1530; --panel: #111b38; --panel-2: #16224a; --line: rgba(150, 172, 255, .14); --line-2: rgba(150, 172, 255, .28);',
    '--text: #eef3ff; --muted: #a9b4d3; --dim: #8b97bb;',
    '--green-2: #a6ee8f; --link: #7db4ff; --cyan: #2edcf2;',
    '--ok: #8be36f; --warn: #f2b755; --bad: #ff8b7b; --info: #7db4ff;',
    '--shadow: none; --pop: 0 24px 70px rgba(0, 0, 0, .55);',
    "[data-theme='dark'] .input { background-color: var(--bg); }",
  ];
  for (const line of dark) assert.ok(css.includes(line), `missing: ${line}`);
});
