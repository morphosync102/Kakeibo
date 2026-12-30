import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

// iPhone notch / status bar with viewportFit "cover" (2026-12-30): the
// "追加しました" toast sat under the clock (safe-area-inset-top about 47px on
// the reported iPhone, 390x844). Static checks: headless Chromium cannot be
// started in the dev container, and Chromium reports env(safe-area-inset-*) as 0.
const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const INSET_TOP = 47;

// Top offset string from `const NAME = { top: "..." }` in app/layout.tsx.
function topOffset(layout, name) {
  const match = new RegExp(`const ${name} = \\{ top: "([^"]+)" \\};`).exec(layout);
  assert.ok(match, `${name} is defined`);
  return match[1];
}

// Pixels of a calc(<n>px + env(safe-area-inset-top)) with the given inset.
function resolveTop(value, insetTop) {
  const match = /^calc\((\d+)px \+ env\(safe-area-inset-top\)\)$/.exec(value);
  assert.ok(match, `"${value}" adds safe-area-inset-top to a px gap`);
  return Number(match[1]) + insetTop;
}

test('toasts start below the status bar: Toaster offset and mobileOffset add safe-area-inset-top', () => {
  const layout = read('app/layout.tsx');
  assert.match(layout, /viewportFit: "cover"/);
  assert.match(layout, /<Toaster richColors position="top-center" offset=\{TOAST_OFFSET\} mobileOffset=\{TOAST_MOBILE_OFFSET\} \/>/);
  const desktop = resolveTop(topOffset(layout, 'TOAST_OFFSET'), INSET_TOP);
  const mobile = resolveTop(topOffset(layout, 'TOAST_MOBILE_OFFSET'), INSET_TOP);
  assert.equal(desktop, 24 + INSET_TOP, 'sonner default 24px gap kept below the inset');
  assert.equal(mobile, 16 + INSET_TOP, 'sonner default 16px gap kept below the inset (390px wide uses mobileOffset)');
  assert.ok(mobile >= INSET_TOP && desktop >= INSET_TOP);
});

test('sonner 2 still maps offset / mobileOffset to the CSS variables its top toaster uses', () => {
  const sonner = read('node_modules/sonner/dist/index.mjs');
  assert.match(sonner, /const prefix = isMobile \? '--mobile-offset' : '--offset';/);
  assert.match(sonner, /\.\.\.assignOffset\(offset, mobileOffset\)/);
  // A string offset is passed to CSS as is, so calc(... env(...)) reaches the browser.
  assert.match(sonner, /typeof offset\[key\] === 'number' \? `\$\{offset\[key\]\}px` : offset\[key\]/);
  const css = read('node_modules/sonner/dist/styles.css');
  assert.match(css, /\[data-sonner-toaster\]\[data-y-position='top'\] \{\s*top: var\(--offset-top\);/);
  const mobile = css.slice(css.indexOf('@media (max-width: 600px)'));
  assert.match(mobile, /\[data-sonner-toaster\]\[data-y-position='top'\] \{\s*top: var\(--mobile-offset-top\);/);
});

test('screens without a sticky header clear the status bar', () => {
  // Calendar and statistics start with the kakeibo switcher or the tabs (no header).
  for (const view of ['components/CalendarView.tsx', 'components/StatisticsView.tsx']) {
    assert.match(read(view), /min-h-screen pt-\[env\(safe-area-inset-top\)\] pb-\[calc\(7rem\+env\(safe-area-inset-bottom\)\)\]/, view);
  }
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
  assert.match(read('app/login/page.tsx'), /fallback=\{<div className="min-h-screen px-4 safe-area-y">/);
});
