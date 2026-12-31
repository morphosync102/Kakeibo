import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digestUtilities, TEST_PROXY_KEY, withKey } from './helpers/gas-proxy-key.mjs';

// Fixed costs limited to some months (Fixed column F `Months`, e.g. "6,12").
// All data below is synthetic.

const __dirname = dirname(fileURLToPath(import.meta.url));
const gasSource = fs.readFileSync(join(__dirname, '../gas/コード.js'), 'utf8');

const DATA_HEADER = ['Date', 'Merchant', 'Amount', 'Category', 'MessageId', 'Timestamp', 'Type'];
const FIXED_HEADER = ['Type', 'Name', 'Amount', 'Day', 'Category'];
const FIXED_HEADER_MONTHS = [...FIXED_HEADER, 'Months'];

function createSheet(name, rows, events) {
  return {
    rows,
    getDataRange: () => ({ getValues: () => rows.map(row => [...row]) }),
    getLastRow: () => rows.length,
    getMaxColumns: () => 26,
    getMaxRows: () => 1000,
    insertColumnsAfter: () => {},
    getRange: (row, column, numRows = 1, numColumns = 1) => ({
      setNumberFormat: (format) => events.push(`format:${name}:${row}:${column}:${format}`),
      getValues: () => rows.slice(row - 1, row - 1 + numRows).map(r => r.slice(column - 1, column - 1 + numColumns)),
      setValue: (value) => {
        events.push(`write:${name}:${row}:${column}`);
        rows[row - 1][column - 1] = value;
      },
      setValues: (values) => {
        events.push(`write:${name}`);
        values.forEach((value, offset) => { rows[row - 1 + offset] = [...value]; });
      },
    }),
    appendRow: (row) => {
      events.push(`append:${name}`);
      rows.push([...row]);
    },
    deleteRow: (row) => {
      events.push(`delete:${name}`);
      rows.splice(row - 1, 1);
    },
  };
}

function loadGas({ sheets = {} } = {}) {
  const events = [];
  const props = { SHEET_ID: 'sheet-id', PROXY_SECRET: TEST_PROXY_KEY };
  const sheetObjects = {};
  for (const [name, rows] of Object.entries(sheets)) sheetObjects[name] = createSheet(name, rows, events);
  const store = new Map();
  const cache = {
    get: (key) => (store.has(key) ? store.get(key) : null),
    getAll: (keys) => Object.fromEntries(keys.filter(k => store.has(k)).map(k => [k, store.get(k)])),
    put: (key, value) => store.set(key, String(value)),
    putAll: (values) => Object.entries(values).forEach(([k, v]) => store.set(k, String(v))),
    remove: (key) => store.delete(key),
    removeAll: (keys) => { events.push('cache:clear'); keys.forEach(k => store.delete(k)); },
  };
  const sandbox = {
    console: { log: () => {}, warn: (...args) => events.push(`warn:${args.join(' ')}`), error: () => {} },
    CacheService: { getScriptCache: () => cache },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock: () => {}, releaseLock: () => {} }) },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (body) => ({ body, setMimeType: () => ({ body }) }),
    },
    GmailApp: { search: () => [], getMessagesForThreads: () => [] },
    PropertiesService: {
      getScriptProperties: () => ({ getProperty: (key) => props[key], setProperty: (key, value) => { props[key] = String(value); } }),
    },
    Session: { getScriptTimeZone: () => 'Asia/Tokyo' },
    SpreadsheetApp: {
      openById: () => ({
        getSheetByName: (name) => sheetObjects[name] || null,
        insertSheet: (name) => (sheetObjects[name] = createSheet(name, [], events)),
      }),
      flush: () => {},
    },
    UrlFetchApp: {},
    Utilities: {
      ...digestUtilities,
      getUuid: () => '00000000-0000-4000-8000-000000000000',
      formatDate: (date) => `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`,
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(gasSource, sandbox);
  return { gas: sandbox, events, sheets: sheetObjects };
}

const post = (gas, payload) => JSON.parse(gas.doPost({ postData: { contents: JSON.stringify(withKey(payload)) } }).body);
const get = (gas, parameter) => JSON.parse(gas.doGet({ parameter: withKey(parameter) }).body);
const added = (sheets, name = 'Data') => sheets[name].rows.slice(1).map(r => [r[0], r[1], r[2], r[4], r[6]]);

// Monthly NISA (no F) and the half-year reversal (Income, 6 and 12)
const nisaSheets = () => ({
  Data: [[...DATA_HEADER]],
  Fixed: [
    [...FIXED_HEADER_MONTHS],
    ['Expense', 'NISA', 30000, 1],
    ['Income', 'NISA取り崩し', 180000, 1, 'その他', '6,12'],
    ['Expense', 'Rent', 80000, 1, '住居費', ''],
  ],
});

// ---------------------------------------------------------------- processing

test('a fixed cost with Months is added only in those months; rows without F stay monthly', () => {
  const { gas, sheets } = loadGas({ sheets: nisaSheets() });
  gas.processFixedCostsForSource('main', new Date(2027, 4, 1)); // May: not a target month
  assert.deepEqual(added(sheets), [
    ['2027/05/01', 'NISA', 30000, 'fixed_202705_NISA_main', 'Expense'],
    ['2027/05/01', 'Rent', 80000, 'fixed_202705_Rent_main', 'Expense'],
  ]);
  gas.processFixedCostsForSource('main', new Date(2027, 5, 1)); // June
  assert.deepEqual(added(sheets).slice(2), [
    ['2027/06/01', 'NISA', 30000, 'fixed_202706_NISA_main', 'Expense'],
    ['2027/06/01', 'NISA取り崩し', 180000, 'fixed_202706_NISA取り崩し_main', 'Income'],
    ['2027/06/01', 'Rent', 80000, 'fixed_202706_Rent_main', 'Expense'],
  ]);
  gas.processFixedCostsForSource('main', new Date(2027, 5, 1));
  assert.equal(sheets.Data.rows.length, 6, 'idempotent within the month');
  gas.processFixedCostsForSource('main', new Date(2027, 11, 1)); // December
  assert.ok(added(sheets).some(r => r[3] === 'fixed_202712_NISA取り崩し_main'));
});

test('a non-target month records nothing in Import_Log, so later adding the month still works', () => {
  const { gas, sheets } = loadGas({ sheets: nisaSheets() });
  gas.processFixedCostsForSource('main', new Date(2027, 4, 1));
  assert.ok(!sheets.Import_Log.rows.some(r => String(r[1]).includes('NISA取り崩し')));
});

test('the catch-up of missed days honours Months too', () => {
  const sheetsIn = {
    Data: [[...DATA_HEADER]],
    Fixed: [[...FIXED_HEADER_MONTHS], ['Income', 'Half', 180000, 10, 'その他', '6,12'], ['Expense', 'Gym', 5000, 12, 'その他', '7']],
  };
  const { gas, sheets } = loadGas({ sheets: sheetsIn });
  gas.processFixedCostsForSource('main', new Date(2027, 5, 5)); // first run
  gas.processFixedCostsForSource('main', new Date(2027, 5, 20)); // 6..19 missed
  assert.deepEqual(added(sheets).map(r => [r[0], r[1]]), [['2027/06/10', 'Half']], 'Gym (July only) is not caught up in June');
  gas.processFixedCostsForSource('main', new Date(2027, 6, 20)); // July: from the 1st
  assert.deepEqual(added(sheets).slice(1).map(r => [r[0], r[1]]), [['2027/07/12', 'Gym']]);
});

test('column F is read only when F1 is the Months header (other F contents keep the row monthly)', () => {
  const sheetsIn = {
    Data: [[...DATA_HEADER]],
    Fixed: [[...FIXED_HEADER, 'メモ'], ['Expense', 'Rent', 80000, 1, '住居費', '6,12']],
  };
  const { gas, sheets } = loadGas({ sheets: sheetsIn });
  gas.processFixedCostsForSource('main', new Date(2027, 4, 1));
  assert.deepEqual(added(sheets).map(r => r[1]), ['Rent']);
  assert.deepEqual(get(gas, { action: 'getFixedCosts' })[0].months, []);
});

test('a single month typed as a number works; an unreadable Months cell is never added (and is logged)', () => {
  const sheetsIn = {
    Data: [[...DATA_HEADER]],
    Fixed: [
      [...FIXED_HEADER_MONTHS],
      ['Expense', 'June', 100, 1, 'その他', 6],
      ['Expense', 'Broken', 100, 1, 'その他', 612],
      ['Expense', 'Text', 100, 1, 'その他', 'June'],
    ],
  };
  const { gas, sheets, events } = loadGas({ sheets: sheetsIn });
  gas.processFixedCostsForSource('main', new Date(2027, 5, 1));
  assert.deepEqual(added(sheets).map(r => r[1]), ['June']);
  assert.ok(events.some(e => e.startsWith('warn:') && e.includes('Broken')));
});

// ---------------------------------------------------------------- getFixedCosts

test('getFixedCosts returns months as sorted numbers: [] for every month, null when unreadable', () => {
  const sheetsIn = nisaSheets();
  sheetsIn.Fixed.push(['Expense', 'Broken', 100, 1, 'その他', 'x']);
  const { gas } = loadGas({ sheets: sheetsIn });
  const list = get(gas, { action: 'getFixedCosts' });
  assert.deepEqual(list.map(r => [r.id, r.name, r.months]), [
    [0, 'NISA', []], [1, 'NISA取り崩し', [6, 12]], [2, 'Rent', []], [3, 'Broken', null],
  ]);
  const legacy = loadGas({ sheets: { Fixed: [[...FIXED_HEADER], ['Expense', 'Rent', 1, 1, '住居費']] } });
  assert.deepEqual(get(legacy.gas, { action: 'getFixedCosts' })[0].months, []);
});

// ---------------------------------------------------------------- addFixedCost

const legacyFixed = () => ({ Data: [[...DATA_HEADER]], Fixed: [[...FIXED_HEADER], ['Expense', 'NISA', 30000, 1, 'その他']] });
const addHalf = (extra) => ({ action: 'addFixedCost', type: 'Income', name: 'NISA取り崩し', amount: 180000, day: 1, category: 'その他', ...extra });

test('addFixedCost stores months sorted as text in F and adds the Months header when F1 is empty', () => {
  const { gas, sheets, events } = loadGas({ sheets: legacyFixed() });
  assert.deepEqual(post(gas, addHalf({ months: [12, 6] })), { success: true });
  assert.equal(sheets.Fixed.rows[0][5], 'Months');
  assert.deepEqual(sheets.Fixed.rows.at(-1), ['Income', 'NISA取り崩し', 180000, 1, 'その他', '6,12']);
  assert.ok(events.includes('format:Fixed:3:6:@'), 'F of the new row is plain text (no 6,12 -> 612)');
  assert.ok(events.includes('cache:clear'));
  assert.deepEqual(get(gas, { action: 'getFixedCosts' }).map(r => r.months), [[], [6, 12]]);
});

test('addFixedCost accepts months as "6,12" text too; omitted, null, "" and [] mean every month and leave F alone', () => {
  const text = loadGas({ sheets: legacyFixed() });
  assert.equal(post(text.gas, addHalf({ months: ' 12, 6 ' })).success, true);
  assert.equal(text.sheets.Fixed.rows.at(-1)[5], '6,12');

  for (const months of [undefined, null, '', []]) {
    const { gas, sheets } = loadGas({ sheets: legacyFixed() });
    assert.equal(post(gas, addHalf(months === undefined ? {} : { months })).success, true);
    assert.deepEqual(sheets.Fixed.rows.at(-1), ['Income', 'NISA取り崩し', 180000, 1, 'その他']);
    assert.equal(sheets.Fixed.rows[0].length, 5, 'no header added');
  }
});

test('addFixedCost rejects invalid months and writes nothing', () => {
  for (const months of [[0], [13], [6, 6], [1.5], ['x'], '6,x', 'June', { 6: true }, [true], Array.from({ length: 13 }, (_, i) => (i % 12) + 1)]) {
    const { gas, sheets } = loadGas({ sheets: legacyFixed() });
    assert.deepEqual(post(gas, addHalf({ months })), { error: 'Invalid months' }, JSON.stringify(months));
    assert.equal(sheets.Fixed.rows.length, 2);
    assert.equal(sheets.Fixed.rows[0].length, 5);
  }
});

test('addFixedCost refuses months when column F already holds something else', () => {
  const { gas, sheets } = loadGas({ sheets: { Fixed: [[...FIXED_HEADER, 'メモ']] } });
  assert.deepEqual(post(gas, addHalf({ months: [6] })), { error: 'Months column in use' });
  assert.equal(sheets.Fixed.rows.length, 1);
  assert.equal(post(gas, addHalf({})).success, true, 'without months it still works');
});

test('addFixedCost refuses a second fixed cost with the same name in the same source (the id would collide)', () => {
  const { gas, sheets } = loadGas({ sheets: { ...legacyFixed(), Yahoo_Fixed: [[...FIXED_HEADER]] } });
  const nisa = { action: 'addFixedCost', type: 'Income', name: ' NISA ', amount: 180000, day: 1, category: 'その他', months: [6, 12] };
  assert.deepEqual(post(gas, nisa), { error: 'Duplicate name' });
  assert.equal(sheets.Fixed.rows.length, 2);
  assert.equal(post(gas, { ...nisa, source: 'yahoo' }).success, true, 'another source is independent');
  assert.equal(post(gas, { ...nisa, name: 'NISA取り崩し' }).success, true);
});

test('Duplicate name also covers a formula-like name (Sheets returns it without the apostrophe)', () => {
  const { gas } = loadGas({ sheets: { Fixed: [[...FIXED_HEADER], ['Expense', '=X', 1, 1, '']] } });
  assert.deepEqual(post(gas, addHalf({ name: '=X' })), { error: 'Duplicate name' });
});

// ---------------------------------------------------------------- deleteFixedCost

const twoRows = () => ({
  Fixed: [
    [...FIXED_HEADER_MONTHS],
    ['Expense', 'Gym', 5000, 1, 'その他', '6'],
    ['Expense', 'Gym2', 5000, 1, 'その他', '6,12'],
  ],
});

test('old UI (no months) still deletes by type/name/amount/day/category, and id-only still works', () => {
  const { gas, sheets } = loadGas({ sheets: twoRows() });
  assert.equal(post(gas, { action: 'deleteFixedCost', id: 1, type: 'Expense', name: 'Gym2', amount: 5000, day: 1, category: 'その他' }).success, true);
  assert.deepEqual(sheets.Fixed.rows.slice(1).map(r => r[1]), ['Gym']);
  assert.equal(post(gas, { action: 'deleteFixedCost', id: 0 }).success, true);
  assert.equal(sheets.Fixed.rows.length, 1);
});

test('new UI sends months and they must match too (order-insensitive); null months is treated as not sent', () => {
  const { gas, sheets } = loadGas({ sheets: twoRows() });
  const base = { action: 'deleteFixedCost', id: 1, type: 'Expense', name: 'Gym2', amount: 5000, day: 1, category: 'その他' };
  assert.deepEqual(post(gas, { ...base, months: [6] }), { error: 'Fixed cost not found' });
  assert.deepEqual(post(gas, { ...base, months: [0] }), { error: 'Invalid months' });
  assert.equal(sheets.Fixed.rows.length, 3);
  assert.equal(post(gas, { ...base, months: [12, 6] }).success, true);
  assert.equal(post(gas, { ...base, id: 0, name: 'Gym', months: null }).success, true);
  assert.equal(sheets.Fixed.rows.length, 1);
});

test('months [] matches a monthly row, including legacy sheets without the Months header', () => {
  const { gas, sheets } = loadGas({ sheets: legacyFixed() });
  assert.equal(post(gas, { action: 'deleteFixedCost', id: 0, type: 'Expense', name: 'NISA', amount: 30000, day: 1, category: 'その他', months: [] }).success, true);
  assert.equal(sheets.Fixed.rows.length, 1);
});

// ---------------------------------------------------------------- review follow-ups

test('addFixedCost does not claim column F (no header written) while rows below already use it', () => {
  const sheetsIn = { Data: [[...DATA_HEADER]], Fixed: [[...FIXED_HEADER], ['Expense', 'Rent', 80000, 1, '住居費', '大家さんに確認']] };
  const { gas, sheets } = loadGas({ sheets: sheetsIn });
  assert.deepEqual(post(gas, addHalf({ months: [6, 12] })), { error: 'Months column in use' });
  assert.equal(sheets.Fixed.rows.length, 2);
  assert.equal(sheets.Fixed.rows[0][5], undefined, 'F1 is left empty');
  gas.processFixedCostsForSource('main', new Date(2027, 4, 1));
  assert.deepEqual(added(sheets).map(r => r[1]), ['Rent'], 'the existing monthly row keeps being added');
  // Blank F cells below (spaces, empty strings) do not count as in use
  const blank = loadGas({ sheets: { Fixed: [[...FIXED_HEADER], ['Expense', 'Rent', 1, 1, '住居費', ' '], ['Expense', 'Gas', 1, 1, 'インフラ', '']] } });
  assert.equal(post(blank.gas, addHalf({ months: [6] })).success, true);
  assert.equal(blank.sheets.Fixed.rows[0][5], 'Months');
});

test('all 12 months are normalized to every month (nothing stored in F)', () => {
  const { gas, sheets } = loadGas({ sheets: legacyFixed() });
  assert.equal(post(gas, addHalf({ months: [...Array(12)].map((_, i) => 12 - i) })).success, true);
  assert.deepEqual(sheets.Fixed.rows.at(-1), ['Income', 'NISA取り崩し', 180000, 1, 'その他']);
  assert.equal(sheets.Fixed.rows[0].length, 5);
  assert.deepEqual(plainMonths(gas, '1,2,3,4,5,6,7,8,9,10,11,12'), []);
});

function plainMonths(gas, value) {
  return JSON.parse(JSON.stringify(gas.parseFixedCostMonths(value)));
}

test('a day 29-31 fixed cost limited to some months falls on the month end of a short target month', () => {
  const sheetsIn = { Data: [[...DATA_HEADER]], Fixed: [[...FIXED_HEADER_MONTHS], ['Expense', 'Feb', 1000, 31, 'その他', '2'], ['Expense', 'Jun', 1000, 31, 'その他', '6']] };
  const { gas, sheets } = loadGas({ sheets: sheetsIn });
  gas.processFixedCostsForSource('main', new Date(2027, 1, 28)); // 2027-02 has 28 days
  assert.deepEqual(added(sheets).map(r => [r[0], r[1]]), [['2027/02/28', 'Feb']]);
  gas.processFixedCostsForSource('main', new Date(2027, 5, 30)); // June ends on the 30th
  assert.deepEqual(added(sheets).slice(1).map(r => [r[0], r[1]]), [['2027/06/30', 'Jun']]);
});

test('across the year end: a December-only cost is added in December, not in January; a January-only one in January', () => {
  const sheetsIn = {
    Data: [[...DATA_HEADER]],
    Fixed: [[...FIXED_HEADER_MONTHS], ['Expense', 'NISA引き出し', 180000, 10, 'その他', '6,12'], ['Expense', 'Jan', 1000, 3, 'その他', '1']],
  };
  const { gas, sheets } = loadGas({ sheets: sheetsIn });
  gas.processFixedCostsForSource('main', new Date(2027, 11, 10));
  gas.processFixedCostsForSource('main', new Date(2027, 11, 31));
  gas.processFixedCostsForSource('main', new Date(2028, 0, 12)); // catch-up from Jan 1st
  assert.deepEqual(added(sheets).map(r => [r[0], r[1], r[3]]), [
    ['2027/12/10', 'NISA引き出し', 'fixed_202712_NISA引き出し_main'],
    ['2028/01/03', 'Jan', 'fixed_202801_Jan_main'],
  ]);
});
