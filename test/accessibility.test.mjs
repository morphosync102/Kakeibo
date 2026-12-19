import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

// IMPROVEMENTS 7-4 (2026-12-09): static checks of the markup.
const root = new URL('../', import.meta.url);
const read = (path) => fs.readFileSync(new URL(path, root), 'utf8');
const tsxFiles = () => {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(new URL(dir, root), { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.tsx')) files.push(path);
    }
  };
  walk('app');
  walk('components');
  return files;
};

test('the document is Japanese', () => {
  const layout = read('app/layout.tsx');
  assert.match(layout, /<html lang="ja">/);
  // Zoom is disabled on purpose since 2026-12-19 (user request: accidental zoom while
  // operating). See test/ui-polish.test.mjs "no zoom" and SPECIFICATION.
});

test('no clickable div: every onClick sits on a button (or link)', () => {
  for (const file of tsxFiles()) {
    assert.doesNotMatch(read(file), /<div[^>]*\sonClick=/, file);
  }
});

test('icon-only buttons have an accessible name', () => {
  let checked = 0;
  for (const file of tsxFiles()) {
    const source = read(file);
    for (const match of source.matchAll(/<button\b((?:=>|[^>])*)>\s*<([A-Z][A-Za-z]*)\b(?:=>|[^>])*\/>\s*<\/button>/g)) {
      checked += 1;
      assert.match(match[1], /aria-label=/, `${file}: <button> with only <${match[2]}>`);
    }
  }
  assert.ok(checked >= 4, `the pattern still finds the icon buttons (${checked})`);
});

test('form labels are tied to their controls', () => {
  const modal = read('components/ExpenseDetailModal.tsx');
  for (const key of ['date', 'amount', 'category']) {
    assert.match(modal, new RegExp(`htmlFor=\\{\`\\$\\{fieldId\\}-${key}\`\\}`), key);
    assert.match(modal, new RegExp(`id=\\{\`\\$\\{fieldId\\}-${key}\`\\}`), key);
  }
  const manage = read('components/ManageView.tsx');
  for (const key of ['day', 'category']) assert.match(manage, new RegExp(`htmlFor=\\{\`\\$\\{fieldId\\}-${key}\`\\}`), key);
  for (const label of ['日付', 'カテゴリ', '内容', '金額', '名前']) assert.match(manage, new RegExp(`aria-label="${label}"`), label);
  for (const file of tsxFiles()) {
    for (const match of read(file).matchAll(/<label\b([^>]*)>([^<]*)<\/label>/g)) {
      assert.match(match[1], /htmlFor=/, `${file}: label "${match[2]}" without htmlFor`);
    }
  }
});
