import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  ALL_MONTHS, fixedCostAddErrorMessage, formatFixedCostMonths, hasFixedCostName, toggleFixedCostMonth,
} from '../lib/fixed-cost-months.ts';

const manageSource = fs.readFileSync(new URL('../components/ManageView.tsx', import.meta.url), 'utf8');

test('months are shown as 6月・12月, every month as 毎月, an unreadable value as a warning', () => {
  assert.equal(formatFixedCostMonths([12, 6]), '6月・12月');
  assert.equal(formatFixedCostMonths([]), '毎月');
  assert.equal(formatFixedCostMonths(undefined), '毎月', 'old GAS without months');
  assert.match(formatFixedCostMonths(null), /読めません/);
  assert.equal(ALL_MONTHS.length, 12);
});

test('toggling keeps the months sorted and unique', () => {
  assert.deepEqual(toggleFixedCostMonth([], 12), [12]);
  assert.deepEqual(toggleFixedCostMonth([12], 6), [6, 12]);
  assert.deepEqual(toggleFixedCostMonth([6, 12], 6), [12]);
});

test('same-name check ignores surrounding spaces; GAS error codes get Japanese messages', () => {
  assert.equal(hasFixedCostName([{ name: 'NISA' }], ' NISA '), true);
  assert.equal(hasFixedCostName([{ name: 'NISA' }], 'NISA取り崩し'), false);
  assert.match(fixedCostAddErrorMessage('Duplicate name'), /同じ名前/);
  assert.match(fixedCostAddErrorMessage('Invalid months'), /対象の月/);
  assert.equal(fixedCostAddErrorMessage('Busy'), '追加に失敗しました');
});

test('the manage view sends months on add and delete and shows them in the list', () => {
  const add = manageSource.slice(manageSource.indexOf('const handleAdd'), manageSource.indexOf('const handleDelete'));
  assert.match(add, /months: newItem\.months/);
  assert.match(add, /hasFixedCostName\(/);
  assert.match(add, /fixedCostAddErrorMessage\(/);
  const del = manageSource.slice(manageSource.indexOf('const handleDelete'), manageSource.lastIndexOf('const cardBg'));
  assert.match(del, /months: Array\.isArray\(item\.months\) \? item\.months : undefined/, 'unreadable months (null) are not sent, so the row can still be deleted');
  assert.match(manageSource, /formatFixedCostMonths\(item\.months\)/);
  assert.match(manageSource, /aria-pressed=\{newItem\.months\.includes\(m\)\}/, 'month toggles expose their state');
  assert.match(manageSource, /min-h-11/, 'toggles are at least 44pt tall');
});

test('all 12 months read as every month; a note warns about days 29-31 when months are chosen', () => {
  assert.equal(formatFixedCostMonths(ALL_MONTHS), '毎月');
  assert.match(manageSource, /1〜28日/);
  assert.match(manageSource, /newItem\.months\.length > 0 && Number\(newItem\.day\) > 28/);
});
