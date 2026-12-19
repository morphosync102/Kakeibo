import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { swipeMonthDelta } from '../lib/gestures.ts';
import { changedFields, describeFields, otherUnsavedFields } from '../lib/expense-edit.ts';
import { applyMerchantCategory, expensesInCategory } from '../lib/expense-analysis.ts';

// IMPROVEMENTS 6-3, 6-4, 6-5, 6-6, 6-8, 6-9 (2026-12-09). Synthetic data only.
const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('6-9: the calendar changes month only on a clearly horizontal swipe', () => {
  const at = (x, y) => ({ x, y });
  assert.equal(swipeMonthDelta(at(200, 100), at(100, 110)), 1, 'left swipe: next month');
  assert.equal(swipeMonthDelta(at(100, 100), at(200, 90)), -1, 'right swipe: previous month');
  assert.equal(swipeMonthDelta(at(200, 100), at(170, 100)), 0, 'too short');
  assert.equal(swipeMonthDelta(at(200, 100), at(120, 30)), 0, 'diagonal vertical scroll (|dx| 80, |dy| 70)');
  assert.equal(swipeMonthDelta(at(200, 100), at(120, 160)), 0, '|dx| 80 is not over 1.5 x |dy| 60');
  assert.equal(swipeMonthDelta(at(200, 100), null), 0, 'a tap (no move)');
  const calendar = read('components/CalendarView.tsx');
  assert.match(calendar, /swipeMonthDelta\(touchStart, touchEnd\)/);
  assert.match(calendar, /clientY/);
});

test('6-4: saving one field warns about the other unsaved edits first', () => {
  const state = { original: { date: '2026-07-05', amount: 1200, category: '' }, date: '2026-07-06', amount: '1500', category: '未分類' };
  assert.deepEqual(changedFields(state), ['date', 'amount']);
  assert.deepEqual(otherUnsavedFields(state, 'date'), ['amount']);
  assert.deepEqual(otherUnsavedFields({ ...state, amount: '1200' }, 'date'), []);
  assert.equal(describeFields(['amount', 'category']), '金額・カテゴリ');
  const modal = read('components/ExpenseDetailModal.tsx');
  for (const field of ['date', 'amount', 'category']) assert.match(modal, new RegExp(`if \\(discardBlocks\\('${field}'\\)\\) return;`), field);
  assert.match(modal, /otherUnsavedFields\(editState, field\)/);
});

test('6-5: a dashboard category lists expenses only, never income rows of the same name', () => {
  const rows = [
    { date: '2026/07/01', merchant: 'A', amount: 100, category: 'その他', type: 'Expense' },
    { date: '2026/07/02', merchant: 'B', amount: 900, category: 'その他', type: 'Income' },
    { date: '2026/07/03', merchant: 'C', amount: 50, category: '', type: 'Expense' },
  ];
  assert.deepEqual(expensesInCategory(rows, 'その他').map(r => r.merchant), ['A']);
  assert.deepEqual(expensesInCategory(rows, '未分類').map(r => r.merchant), ['C']);
  assert.match(read('components/Dashboard.tsx'), /expensesInCategory\(currentViewData, selectedCategory\)/);
});

test('6-8: a merchant-wide category change updates every row of that merchant on screen; unchanged cannot be saved', () => {
  const rows = [
    { date: '2026/07/01', merchant: 'Shop', amount: 1, category: '食費' },
    { date: '2026/07/02', merchant: 'Other', amount: 2, category: '食費' },
    { date: '2026/06/30', merchant: 'Shop', amount: 3, category: '未分類' },
  ];
  const next = applyMerchantCategory(rows, 'Shop', 'カフェ');
  assert.deepEqual(next.map(r => r.category), ['カフェ', '食費', 'カフェ']);
  assert.equal(rows[0].category, '食費', 'the input is not mutated');
  assert.equal(applyMerchantCategory(next, 'Shop', 'カフェ'), next, 'no change: same array');
  const modal = read('components/ExpenseDetailModal.tsx');
  assert.match(modal, /onLocalMerchantUpdate\(expense\.merchant, category\)/);
  assert.match(modal, /disabled=\{selectedCategory === originalCategory\}/);
  for (const view of ['components/Dashboard.tsx', 'components/CalendarView.tsx']) {
    assert.match(read(view), /onLocalMerchantUpdate=\{updateMerchantLocal\}/, view);
  }
});

test('6-3: the detail modal follows the app theme, not the OS', () => {
  assert.match(read('app/globals.css'), /@custom-variant dark \(&:where\(\.dark, \.dark \*\)\);/);
  assert.match(read('components/ExpenseDetailModal.tsx'), /clsx\(isDarkMode && "dark"/);
  for (const view of ['components/Dashboard.tsx', 'components/CalendarView.tsx']) {
    assert.match(read(view), /isDarkMode=\{isDarkMode\}/, view);
  }
});

test('6-6: iPhone safe areas: viewport-fit cover, defined utilities, bottom padding clears the nav', () => {
  assert.match(read('app/layout.tsx'), /viewportFit: "cover"/);
  const css = read('app/globals.css');
  assert.match(css, /@utility safe-area-top \{[^}]*env\(safe-area-inset-top\)/);
  assert.match(css, /@utility scrollbar-hide/);
  for (const view of ['components/Dashboard.tsx', 'components/ManageView.tsx']) {
    const source = read(view);
    assert.match(source, /min-h-screen pb-\[calc\(7rem\+env\(safe-area-inset-bottom\)\)\]/, view);
    assert.doesNotMatch(source, /py-4 [^"]*safe-area-top/, `${view}: py-4 would fight safe-area-top`);
  }
});

test('no zoom: viewport fixes the scale and pinch / double-tap are blocked (2026-12-19)', () => {
  const layout = read('app/layout.tsx');
  assert.match(layout, /maximumScale: 1,/);
  assert.match(layout, /minimumScale: 1,/);
  assert.match(layout, /userScalable: false,/);
  assert.match(layout, /<ZoomGuard \/>/);
  assert.match(read('app/globals.css'), /touch-action: manipulation;/);
  const guard = read('components/ZoomGuard.tsx');
  for (const ev of ['gesturestart', 'gesturechange', 'touchmove']) assert.match(guard, new RegExp(`'${ev}'`), ev);
  assert.match(guard, /e\.touches\.length > 1/, 'only multi-finger moves are blocked, so swipes still work');
  assert.match(guard, /passive: false/);
});
