import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

// iPhone notch / status bar with viewportFit "cover" (2026-12-30): the
// "追加しました" toast sat under the clock (safe-area-inset-top about 47px on
// the reported iPhone, 390x844). Headless Chromium cannot be started in the
// dev container, so the toast position is computed from sonner's own CSS.
const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const INSET_TOP = 47;

// sonner 2 injects its CSS from dist/index.mjs (__insertCSS("...")), not from
// dist/styles.css. Take that string and the real assignOffset() that turns the
// Toaster's offset / mobileOffset props into CSS variables.
const sonnerSource = read('node_modules/sonner/dist/index.mjs');
const sonnerCss = JSON.parse(/__insertCSS\(("(?:[^"\\]|\\.)*")\);/.exec(sonnerSource)[1]);
function sonnerFunction(name) {
  const start = sonnerSource.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `sonner defines ${name}`);
  let depth = 0;
  for (let i = sonnerSource.indexOf('{', start); i < sonnerSource.length; i++) {
    if (sonnerSource[i] === '{') depth++;
    if (sonnerSource[i] === '}' && --depth === 0) return sonnerSource.slice(start, i + 1);
  }
  throw new Error(`unterminated ${name}`);
}
const constant = name => new RegExp(`const ${name} = '([^']+)';`).exec(sonnerSource)[1];
const assignOffset = new Function('VIEWPORT_OFFSET', 'MOBILE_VIEWPORT_OFFSET',
  `${sonnerFunction('assignOffset')}; return assignOffset;`)(constant('VIEWPORT_OFFSET'), constant('MOBILE_VIEWPORT_OFFSET'));

// Declarations of `selector` that apply at this viewport width, in cascade
// order (top-level rules and @media (max-width:Npx) blocks; same specificity).
function declarations(css, selector, width) {
  const out = {};
  const rules = (text, active) => {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf('{', i);
      if (open < 0) break;
      const head = text.slice(i, open).trim();
      if (head.startsWith('@')) {
        let depth = 1, j = open + 1;
        for (; depth > 0; j++) { if (text[j] === '{') depth++; if (text[j] === '}') depth--; }
        const max = /^@media \(max-width:(\d+)px\)$/.exec(head);
        if (max) rules(text.slice(open + 1, j - 1), active && width <= Number(max[1]));
        i = j;
        continue;
      }
      const close = text.indexOf('}', open);
      if (active && head.split(',').includes(selector)) {
        for (const decl of text.slice(open + 1, close).split(';')) {
          const colon = decl.indexOf(':');
          if (colon > 0) out[decl.slice(0, colon).trim()] = decl.slice(colon + 1).trim();
        }
      }
      i = close + 1;
    }
  };
  rules(css, true);
  return out;
}

// Pixels of a value made of px, var(--x) from `vars`, env(safe-area-inset-top)
// and calc(a + b).
function px(value, vars, insetTop) {
  const v = value.trim();
  let m;
  if ((m = /^var\((--[\w-]+)\)$/.exec(v))) return px(vars[m[1]], vars, insetTop);
  if (v === 'env(safe-area-inset-top)') return insetTop;
  if ((m = /^(-?\d+(?:\.\d+)?)px$/.exec(v))) return Number(m[1]);
  if (v === '0') return 0;
  if ((m = /^calc\((.+) \+ (.+)\)$/.exec(v))) return px(m[1], vars, insetTop) + px(m[2], vars, insetTop);
  throw new Error(`unsupported CSS value ${v}`);
}

// Top edge of the front toast of <Toaster position="top-center" .../>.
function toastTop({ offset, mobileOffset }, width, insetTop) {
  const vars = assignOffset(offset, mobileOffset);
  const toaster = declarations(sonnerCss, '[data-sonner-toaster][data-y-position=top]', width);
  const toast = declarations(sonnerCss, '[data-sonner-toast][data-y-position=top]', width);
  assert.equal(toast.top, '0', 'the front toast sits at the top of the toaster');
  return px(toaster.top, vars, insetTop) + px(toast.top, vars, insetTop);
}

test('toasts start below the status bar on a 390x844 iPhone (sonner CSS + offsets)', async () => {
  const { TOAST_OFFSET, TOAST_MOBILE_OFFSET } = await import('../lib/toast-offset.ts');
  const ours = { offset: TOAST_OFFSET, mobileOffset: TOAST_MOBILE_OFFSET };
  assert.equal(toastTop({}, 390, INSET_TOP), 16, 'sonner default: 16px, under the 47px status bar (the bug)');
  assert.equal(toastTop(ours, 390, INSET_TOP), 16 + INSET_TOP, 'mobileOffset: 16px below the status bar');
  assert.equal(toastTop(ours, 1024, INSET_TOP), 24 + INSET_TOP, 'wide screens: 24px below the inset');
  assert.equal(toastTop(ours, 390, 0), 16, 'no notch: unchanged');
  const layout = read('app/layout.tsx');
  assert.match(layout, /viewportFit: "cover"/);
  assert.match(layout, /<Toaster richColors position="top-center" offset=\{TOAST_OFFSET\} mobileOffset=\{TOAST_MOBILE_OFFSET\} \/>/);
  // The Toaster puts assignOffset()'s variables on its <ol>.
  assert.match(sonnerSource, /\.\.\.assignOffset\(offset, mobileOffset\)/);
});

test('screens without a sticky header clear the status bar', () => {
  // Calendar and statistics start with the kakeibo switcher or the tabs (no header).
  for (const view of ['components/CalendarView.tsx', 'components/StatisticsView.tsx']) {
    const source = read(view);
    assert.match(source, /min-h-screen pt-\[env\(safe-area-inset-top\)\] pb-\[calc\(7rem\+env\(safe-area-inset-bottom\)\)\]/, view);
    // Scrolled content passes under a band, not under the clock.
    assert.match(source, /<SafeAreaTopBand isDarkMode=\{isDarkMode\} \/>/, view);
  }
  const band = read('components/SafeAreaTopBand.tsx');
  assert.match(band, /'fixed top-0 inset-x-0 z-40 h-\[env\(safe-area-inset-top\)\] pointer-events-none', isDarkMode \? 'bg-slate-950' : 'bg-white'/);
  // Same colors as the sticky headers it stands in for.
  assert.match(read('components/Dashboard.tsx'), /const headerBg = isDarkMode \? 'bg-slate-950 [^']*' : 'bg-white [^']*';/);
  // Dashboard and manage keep the sticky header with safe-area-top (6-6).
  for (const view of ['components/Dashboard.tsx', 'components/ManageView.tsx']) {
    assert.match(read(view), /sticky top-0 [^"]*safe-area-top/, view);
  }
  // The detail modal pads its overlay and caps its height by both insets.
  const modal = read('components/ExpenseDetailModal.tsx');
  assert.match(modal, /fixed inset-0 [^"]*pt-\[calc\(1rem\+env\(safe-area-inset-top\)\)\] pb-\[calc\(1rem\+env\(safe-area-inset-bottom\)\)\]/);
  assert.match(modal, /max-h-\[calc\(100dvh-2rem-env\(safe-area-inset-top\)-env\(safe-area-inset-bottom\)\)\]/);
});

test('centered pages (login / lock screen, invite, settings) pad by both insets', () => {
  const css = read('app/globals.css');
  assert.match(css, /@utility safe-area-y \{\s*padding-top: calc\(1rem \+ env\(safe-area-inset-top\)\);\s*padding-bottom: calc\(1rem \+ env\(safe-area-inset-bottom\)\);\s*\}/);
  for (const page of ['app/login/LoginForm.tsx', 'app/invite/page.tsx', 'app/settings/passkeys/page.tsx', 'app/settings/line/page.tsx']) {
    const source = read(page);
    assert.match(source, /min-h-screen bg-\w+-50 px-4 safe-area-y"/, page);
    assert.doesNotMatch(source, /min-h-screen bg-\w+-50 p-4"/, `${page}: p-4 would override safe-area-y`);
  }
  for (const page of ['app/login/page.tsx', 'app/manage/page.tsx']) {
    assert.match(read(page), /fallback=\{<div className="min-h-screen px-4 safe-area-y">/, page);
  }
});
