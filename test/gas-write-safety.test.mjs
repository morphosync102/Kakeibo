import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digestUtilities, TEST_PROXY_KEY, withKey } from './helpers/gas-proxy-key.mjs';

// Regression tests for GAS write safety (IMPROVEMENTS 4-2, 4-4, 4-5, 4-6).
// All data below is synthetic.

const __dirname = dirname(fileURLToPath(import.meta.url));
const gasSource = fs.readFileSync(join(__dirname, '../gas/コード.js'), 'utf8');

const DATA_HEADER = ['Date', 'Merchant', 'Amount', 'Category', 'MessageId', 'Timestamp', 'Type'];
const FIXED_HEADER = ['Type', 'Name', 'Amount', 'Day', 'Category'];
const CACHE_VALUE_LIMIT = 100 * 1024; // bytes, as in Apps Script CacheService

function createSheet(name, rows, events) {
  return {
    rows,
    getDataRange: () => {
      events.push(`read:${name}`);
      return { getValues: () => rows.map(row => [...row]) };
    },
    getLastRow: () => rows.length,
    getMaxColumns: () => 26,
    getMaxRows: () => 1000,
    insertColumnsAfter: () => {},
    getRange: (row, column, numRows = 1, numColumns = 1) => ({
      setNumberFormat: (format) => events.push(`format:${name}:${column}:${format}`),
      getValues: () => {
        events.push(`read:${name}`);
        return rows.slice(row - 1, row - 1 + numRows).map(r => r.slice(column - 1, column - 1 + numColumns));
      },
      setValue: (value) => {
        events.push(`write:${name}`);
        rows[row - 1][column - 1] = value;
      },
      setValues: (values) => {
        events.push(`write:${name}`);
        values.forEach((value, offset) => { rows[row - 1 + offset] = [...value]; });
      },
    }),
    appendRow: (row) => {
      events.push(`write:${name}`);
      rows.push([...row]);
    },
    deleteRow: (row) => {
      events.push(`write:${name}`);
      if (row < 1 || row > rows.length) throw new Error('Row out of range');
      rows.splice(row - 1, 1);
    },
  };
}

function createCache(events) {
  const store = new Map();
  const assertSize = (value) => {
    if (Buffer.byteLength(String(value), 'utf8') > CACHE_VALUE_LIMIT) throw new Error('Argument too large: value');
  };
  return {
    store,
    failPutAll: false,
    failGenPut: false,
    failRemoveAll: false,
    get(key) { return store.has(key) ? store.get(key) : null; },
    getAll(keys) {
      const out = {};
      keys.forEach(key => { if (store.has(key)) out[key] = store.get(key); });
      return out;
    },
    put(key, value) {
      if (this.failGenPut && key.endsWith('_gen')) throw new Error('Cache put failure');
      assertSize(value);
      events.push(`cache:put:${key}`);
      store.set(key, String(value));
    },
    putAll(values) {
      if (this.failPutAll) throw new Error('Cache service failure');
      Object.values(values).forEach(assertSize);
      Object.entries(values).forEach(([key, value]) => store.set(key, String(value)));
    },
    remove(key) { store.delete(key); },
    removeAll(keys) {
      if (this.failRemoveAll) throw new Error('Cache remove failure');
      events.push('cache:clear');
      keys.forEach(key => store.delete(key));
    },
  };
}

function loadGas({ sheets = {}, lockAvailable = true, onLock, gmail, properties = {} } = {}) {
  const events = [];
  const props = { SHEET_ID: 'sheet-id', PROXY_SECRET: TEST_PROXY_KEY, ...properties };
  const sheetObjects = {};
  for (const [name, rows] of Object.entries(sheets)) sheetObjects[name] = createSheet(name, rows, events);
  const cache = createCache(events);
  const lock = {
    tryLock: (ms) => {
      events.push('lock:try');
      events.push(`lock:wait:${ms}`);
      if (onLock) onLock();
      if (!lockAvailable) return false;
      events.push('lock:acquired');
      return true;
    },
    waitLock: () => { throw new Error('use tryLock'); },
    releaseLock: () => events.push('lock:released'),
  };
  const sandbox = {
    console: { log: () => {}, warn: (...args) => events.push(`warn:${args.join(' ')}`), error: () => {} },
    CacheService: { getScriptCache: () => cache },
    LockService: { getScriptLock: () => lock },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (body) => ({ body, setMimeType: () => ({ body }) }),
    },
    GmailApp: gmail || { search: () => [], getMessagesForThreads: () => [] },
    PropertiesService: {
      getScriptProperties: () => ({ getProperty: (key) => props[key], setProperty: (key, value) => { props[key] = String(value); } }),
    },
    Session: { getScriptTimeZone: () => 'Asia/Tokyo' },
    SpreadsheetApp: {
      openById: () => ({
        getSheetByName: (name) => sheetObjects[name] || null,
        insertSheet: (name) => (sheetObjects[name] = createSheet(name, [], events)),
      }),
      flush: () => events.push('flush'),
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
  return { gas: sandbox, events, cache, sheets: sheetObjects, props };
}

const post = (gas, payload) => JSON.parse(gas.doPost({ postData: { contents: JSON.stringify(withKey(payload)) } }).body);
const get = (gas, parameter) => JSON.parse(gas.doGet({ parameter: withKey(parameter) }).body);

const dataRows = () => [
  [...DATA_HEADER],
  ['2026/07/01', 'Store A', 1000, '食費', 'msg-1', 'ts', 'Expense'],
];
const fixedRows = () => [
  [...FIXED_HEADER],
  ['Expense', 'Rent', 80000, 27, '住居費'],
  ['Expense', 'Phone', 3000, 10, 'インフラ'],
  ['Income', 'Salary', 300000, 25, '給料'],
];

// ---------------------------------------------------------------- 4-5 lock

test('doPost writes run inside the script lock: read and write happen after acquiring, then flush and release', () => {
  const { gas, events } = loadGas({ sheets: { Data: dataRows() } });
  const result = post(gas, {
    action: 'updateTransaction', id: 'msg-1', currentDate: '2026/07/01',
    currentMerchant: 'Store A', currentAmount: 1000, amount: 1200,
  });
  assert.equal(result.success, true);
  const acquired = events.indexOf('lock:acquired');
  assert.ok(acquired !== -1);
  assert.ok(events.indexOf('read:Data') > acquired, 'rows must be (re)read after the lock is held');
  assert.ok(events.indexOf('write:Data') > acquired);
  assert.ok(events.indexOf('cache:clear') > acquired && events.indexOf('cache:clear') < events.indexOf('lock:released'));
  assert.ok(events.indexOf('flush') < events.indexOf('lock:released'));
  assert.equal(events.filter(e => e === 'lock:released').length, 1);
});

test('every doPost write action takes the lock', () => {
  const payloads = [
    { action: 'addTransaction', date: '2026/07/05', merchant: 'X', amount: 100, category: '食費' },
    { action: 'deleteTransaction', id: 'msg-1', date: '2026/07/01', merchant: 'Store A', amount: 1000 },
    { action: 'updateTransactionDate', id: 'msg-1', currentDate: '2026/07/01', merchant: 'Store A', amount: 1000, date: '2026/07/02' },
    { action: 'updateCategory', merchant: 'Store A', category: 'カフェ' },
    { action: 'addFixedCost', type: 'Expense', name: 'Gym', amount: 5000, day: 1, category: 'その他' },
    { action: 'deleteFixedCost', id: 0, type: 'Expense', name: 'Rent', amount: 80000, day: 27 },
  ];
  for (const payload of payloads) {
    const { gas, events } = loadGas({
      sheets: { Data: dataRows(), Config: [['支払い先', '分類']], Fixed: fixedRows(), Yahoo_Data: [[...DATA_HEADER]], Yahoo_Config: [['支払い先', '分類']] },
    });
    const result = post(gas, payload);
    assert.equal(result.success, true, `${payload.action}: ${JSON.stringify(result)}`);
    const writes = events.map((e, i) => [e, i]).filter(([e]) => e.startsWith('write:'));
    assert.ok(writes.length > 0, payload.action);
    for (const [, index] of writes) {
      assert.ok(index > events.indexOf('lock:acquired') && index < events.indexOf('lock:released'), `${payload.action} wrote outside the lock`);
    }
  }
});

test('a busy lock returns {error: "Busy"} without touching the sheet', () => {
  const { gas, events, sheets } = loadGas({ sheets: { Data: dataRows() }, lockAvailable: false });
  const result = post(gas, { action: 'addTransaction', date: '2026/07/05', merchant: 'X', amount: 100, category: '食費' });
  assert.deepEqual(result, { error: 'Busy' });
  assert.equal(sheets.Data.rows.length, 2);
  assert.ok(!events.some(e => e.startsWith('write:') || e.startsWith('read:')));
  assert.ok(!events.includes('lock:released'), 'a lock that was not acquired is not released');
});

test('the lock is released even when the write throws', () => {
  const { gas, events, sheets } = loadGas({ sheets: { Data: dataRows() } });
  sheets.Data.appendRow = () => { throw new Error('Service error'); };
  const result = post(gas, { action: 'addTransaction', date: '2026/07/05', merchant: 'X', amount: 100, category: '食費' });
  assert.match(result.error, /Service error/);
  assert.equal(events.filter(e => e === 'lock:released').length, 1);
});

test('processFixedCosts waits longer for the lock (trigger run) and logs that a later run catches up', () => {
  const today = new Date();
  const fixed = [[...FIXED_HEADER], ['Expense', 'Daily', 100, today.getDate(), '固定費']];
  const busy = loadGas({ sheets: { Data: [[...DATA_HEADER]], Fixed: fixed }, lockAvailable: false });
  busy.gas.processFixedCostsForSource('main'); // the source whose sheets exist (a missing one is skipped before the lock)
  assert.ok(busy.events.includes('lock:wait:120000'));
  const warning = busy.events.find(e => e.startsWith('warn:'));
  assert.match(warning, /NOT added in this run/);
  assert.match(warning, /catches up/);

  const web = loadGas({ sheets: { Data: dataRows() } });
  post(web.gas, { action: 'addTransaction', date: '2026/07/05', merchant: 'X', amount: 100, category: '食費' });
  assert.ok(web.events.includes('lock:wait:20000'), 'web app writes keep the shorter wait');
});

test('processFixedCosts takes the lock per source and skips (logged) when busy', () => {
  const today = new Date();
  const fixed = [[...FIXED_HEADER], ['Expense', 'Daily', 100, today.getDate(), '固定費']];
  const busy = loadGas({ sheets: { Data: [[...DATA_HEADER]], Fixed: fixed.map(r => [...r]) }, lockAvailable: false });
  busy.gas.processFixedCostsForSource('main');
  assert.equal(busy.sheets.Data.rows.length, 1);
  assert.ok(busy.events.some(e => e.startsWith('warn:')), 'a skipped run is logged');

  const ok = loadGas({ sheets: { Data: [[...DATA_HEADER]], Fixed: fixed.map(r => [...r]) } });
  ok.gas.processFixedCostsForSource('main');
  ok.gas.processFixedCostsForSource('main'); // second run must not duplicate
  assert.equal(ok.sheets.Data.rows.length, 2);
  assert.ok(ok.events.indexOf('read:Data') > ok.events.indexOf('lock:acquired'));
});

function jcbGmail(messageId) {
  const message = {
    getId: () => messageId,
    getSubject: () => 'JCBカード／ショッピングご利用のお知らせ',
    getPlainBody: () => '【ご利用日時(日本時間)】 2026/07/03 12:00\n【ご利用金額】 1,234円\n【ご利用先】 TEST SHOP\n',
  };
  return { search: () => [{}], getMessagesForThreads: () => [[message]] };
}

test('email import checks duplicates inside the lock (a concurrent import cannot double-insert)', () => {
  const yahooData = [[...DATA_HEADER]];
  const { gas, events, sheets } = loadGas({
    sheets: { Yahoo_Data: yahooData, Yahoo_Config: [['支払い先', '分類']] },
    gmail: jcbGmail('jcb-1'),
    // Another execution imports the same message while this one waits for the lock
    onLock: () => yahooData.push(['2026/07/03', 'TEST SHOP', 1234, '未分類', 'jcb-1', 'ts', 'Expense']),
  });
  gas.extractJcbEmails();
  assert.equal(sheets.Yahoo_Data.rows.length, 2, 'the row inserted by the other run is not duplicated');
  assert.equal(events.filter(e => e === 'lock:released').length, 1);
});

test('email import appends new rows under the lock and skips when busy', () => {
  const ok = loadGas({ sheets: { Yahoo_Data: [[...DATA_HEADER]], Yahoo_Config: [['支払い先', '分類']] }, gmail: jcbGmail('jcb-2') });
  ok.gas.extractJcbEmails();
  assert.equal(ok.sheets.Yahoo_Data.rows.length, 2);
  assert.equal(ok.sheets.Yahoo_Data.rows[1][4], 'jcb-2');
  const writeAt = ok.events.indexOf('write:Yahoo_Data');
  assert.ok(writeAt > ok.events.indexOf('lock:acquired') && writeAt < ok.events.indexOf('lock:released'));

  const busy = loadGas({ sheets: { Yahoo_Data: [[...DATA_HEADER]], Yahoo_Config: [['支払い先', '分類']] }, gmail: jcbGmail('jcb-3'), lockAvailable: false });
  busy.gas.extractJcbEmails();
  assert.equal(busy.sheets.Yahoo_Data.rows.length, 1);
  assert.ok(busy.events.some(e => e.startsWith('warn:')));
});

test('LINE webhook payloads are still acknowledged without a lock or source', () => {
  const { gas, events } = loadGas({ sheets: { Data: dataRows() } });
  const result = post(gas, { destination: 'synthetic-destination', events: [] });
  assert.deepEqual(result, { success: true, ignored: 'lineWebhook' });
  assert.ok(!events.includes('lock:try'));
});

// ---------------------------------------------------------------- 4-2 cache

function bigDataRows(count) {
  const rows = [[...DATA_HEADER]];
  for (let i = 0; i < count; i++) {
    rows.push(['2026/07/01', `テスト店舗${i}の長い名前`.repeat(3), 1000 + i, '食費', `msg-${i}`, 'ts', 'Expense']);
  }
  return rows;
}

test('a list larger than one cache value is chunked, served from cache, and still answers if caching fails', () => {
  const rows = bigDataRows(1500);
  const { gas, events, cache } = loadGas({ sheets: { Data: rows } });
  const first = get(gas, {});
  assert.equal(first.length, 1500);
  assert.ok(Buffer.byteLength(JSON.stringify(first), 'utf8') > CACHE_VALUE_LIMIT, 'fixture must exceed a single cache value');
  for (const value of cache.store.values()) assert.ok(Buffer.byteLength(value, 'utf8') <= CACHE_VALUE_LIMIT);

  const readsBefore = events.filter(e => e === 'read:Data').length;
  const second = get(gas, { source: 'main' });
  assert.deepEqual(second, first);
  assert.equal(events.filter(e => e === 'read:Data').length, readsBefore, 'second read is served from the chunked cache');

  const failing = loadGas({ sheets: { Data: bigDataRows(10) } });
  failing.cache.failPutAll = true;
  assert.equal(get(failing.gas, {}).length, 10, 'a cache failure must not fail doGet');
  assert.equal(get(failing.gas, { action: 'getFixedCosts' }).length, 0);
});

test('a missing chunk is treated as a cache miss', () => {
  const { gas, events, cache } = loadGas({ sheets: { Data: bigDataRows(1500) } });
  get(gas, {});
  const chunkKey = [...cache.store.keys()].find(key => /^kakeibo_main_data_.+_\d+$/.test(key));
  assert.ok(chunkKey, 'expected chunk keys');
  cache.store.delete(chunkKey);
  const readsBefore = events.filter(e => e === 'read:Data').length;
  assert.equal(get(gas, {}).length, 1500);
  assert.equal(events.filter(e => e === 'read:Data').length, readsBefore + 1);
});

test('writes clear every chunk, and main/yahoo use separate cache keys', () => {
  const { gas, cache } = loadGas({ sheets: { Data: bigDataRows(1500), Yahoo_Data: [[...DATA_HEADER], ['2026/07/09', 'Y', 1, '食費', 'y-1', 'ts', 'Expense']] } });
  get(gas, {});
  const yahoo = get(gas, { source: 'yahoo' });
  assert.equal(yahoo.length, 1);
  assert.equal(get(gas, { source: '' }).length, 1500, "'' shares the main cache");
  assert.ok([...cache.store.keys()].some(key => key.startsWith('kakeibo_yahoo_data')));

  assert.equal(post(gas, { action: 'addTransaction', date: '2026/07/05', merchant: 'X', amount: 100, category: '食費' }).success, true);
  assert.ok(![...cache.store.keys()].some(key => key.startsWith('kakeibo_main_data')), 'old main chunks are removed (best effort)');
  assert.ok([...cache.store.keys()].some(key => key.startsWith('kakeibo_yahoo_data')), 'the yahoo cache is untouched by a main write');
  assert.equal(get(gas, {}).length, 1501);
});

test('a legacy single-value cache entry is ignored instead of being misread', () => {
  const { gas, cache } = loadGas({ sheets: { Data: dataRows() } });
  cache.store.set('kakeibo_main_data', JSON.stringify([{ id: 'stale' }]));
  const result = get(gas, {});
  assert.equal(result[0].id, 'msg-1');
});

// ---------------------------------------------------------------- 4-4 deleteFixedCost

test('deleteFixedCost with match fields deletes the row at id when it matches', () => {
  const { gas, sheets } = loadGas({ sheets: { Fixed: fixedRows() } });
  const result = post(gas, { action: 'deleteFixedCost', id: 1, type: 'Expense', name: 'Phone', amount: 3000, day: 10, category: 'インフラ' });
  assert.equal(result.success, true);
  assert.deepEqual(sheets.Fixed.rows.map(r => r[1]), ['Name', 'Rent', 'Salary']);
});

test('deleteFixedCost with a stale id finds the matching row instead of deleting a neighbour', () => {
  const { gas, sheets } = loadGas({ sheets: { Fixed: fixedRows() } });
  // id 0 is now Rent, but the client's list still shows Salary at id 0
  const result = post(gas, { action: 'deleteFixedCost', id: 0, type: 'Income', name: 'Salary', amount: 300000, day: 25 });
  assert.equal(result.success, true);
  assert.deepEqual(sheets.Fixed.rows.map(r => r[1]), ['Name', 'Rent', 'Phone']);
});

test('deleteFixedCost returns "Fixed cost not found" when no row matches', () => {
  const { gas, sheets } = loadGas({ sheets: { Fixed: fixedRows() } });
  for (const payload of [
    { id: 0, type: 'Expense', name: 'Rent', amount: 99999, day: 27 },
    { id: 0, type: 'Expense', name: 'Rent', amount: 80000, day: 27, category: '違うカテゴリ' },
    { id: 'abc', type: 'Expense', name: 'Nothing', amount: 1, day: 1 },
  ]) {
    assert.deepEqual(post(gas, { action: 'deleteFixedCost', ...payload }), { error: 'Fixed cost not found' });
  }
  assert.equal(sheets.Fixed.rows.length, 4);
});

test('legacy id-only deleteFixedCost still works for valid ids and never deletes the header', () => {
  const ok = loadGas({ sheets: { Fixed: fixedRows() } });
  assert.equal(post(ok.gas, { action: 'deleteFixedCost', id: 2 }).success, true);
  assert.deepEqual(ok.sheets.Fixed.rows.map(r => r[1]), ['Name', 'Rent', 'Phone']);
  assert.equal(post(ok.gas, { action: 'deleteFixedCost', id: '0' }).success, true);
  assert.deepEqual(ok.sheets.Fixed.rows.map(r => r[1]), ['Name', 'Phone']);

  for (const id of [-1, -2, 1.5, '1abc', '', null, undefined, 3, 100, 'NaN', true]) {
    const { gas, sheets } = loadGas({ sheets: { Fixed: fixedRows() } });
    const result = post(gas, { action: 'deleteFixedCost', id });
    assert.ok(result.error, `id ${JSON.stringify(id)} must be rejected`);
    assert.equal(sheets.Fixed.rows.length, 4);
    assert.deepEqual(sheets.Fixed.rows[0], FIXED_HEADER);
  }
});

// ---------------------------------------------------------------- 4-6 source

test('only undefined, "", "main" and "yahoo" are accepted as source', () => {
  for (const source of ['Yahoo', 'MAIN', 'other', 'yahoo ', 1, {}]) {
    const { gas, sheets, events } = loadGas({ sheets: { Data: dataRows(), Yahoo_Data: [[...DATA_HEADER]] } });
    assert.deepEqual(post(gas, { action: 'addTransaction', source, date: '2026/07/05', merchant: 'X', amount: 100 }), { error: 'Invalid source' });
    assert.equal(sheets.Data.rows.length, 2);
    assert.equal(sheets.Yahoo_Data.rows.length, 1);
    assert.ok(!events.includes('lock:try'));
    if (typeof source === 'string') {
      assert.deepEqual(get(gas, { source }), { error: 'Invalid source' });
      assert.deepEqual(get(gas, { source, action: 'getFixedCosts' }), { error: 'Invalid source' });
    }
  }
});

test('valid sources keep writing to their own sheets', () => {
  for (const [source, sheet] of [[undefined, 'Data'], ['', 'Data'], ['main', 'Data'], ['yahoo', 'Yahoo_Data']]) {
    const { gas, sheets } = loadGas({ sheets: { Data: [[...DATA_HEADER]], Yahoo_Data: [[...DATA_HEADER]] } });
    assert.equal(post(gas, { action: 'addTransaction', source, date: '2026/07/05', merchant: 'X', amount: 100, category: '食費' }).success, true);
    assert.equal(sheets[sheet].rows.length, 2, `source ${JSON.stringify(source)} -> ${sheet}`);
    assert.equal(sheets[sheet === 'Data' ? 'Yahoo_Data' : 'Data'].rows.length, 1);
  }
});

// ---------------------------------------------------------------- cache generation (stale-save race)

const genOf = (cache, source) => cache.store.get(`kakeibo_${source}_gen`);

test('a read that started before a write does not cache its stale list', () => {
  const { gas, cache, sheets } = loadGas({ sheets: { Data: dataRows() } });
  const original = sheets.Data.getDataRange;
  let raced = true; // armed after warm-up
  sheets.Data.getDataRange = () => {
    const values = original().getValues(); // the read sees the pre-write sheet
    if (!raced) {
      raced = true;
      // A write (and its clearCache) lands before this read stores its result
      assert.equal(post(gas, { action: 'addTransaction', date: '2026/07/05', merchant: 'New', amount: 100, category: '食費' }).success, true);
    }
    return { getValues: () => values };
  };
  get(gas, {}); // warm: creates the generation and caches
  cache.store.forEach((_, key) => { if (key.startsWith('kakeibo_main_data_')) cache.store.delete(key); });
  raced = false;

  const stale = get(gas, {});
  assert.equal(stale.length, 1, 'the racing read itself still answers with what it read');
  const fresh = get(gas, {});
  assert.equal(fresh.length, 2, 'the next read must not be served the stale list');
  assert.ok(fresh.some(row => row.merchant === 'New'));
});

test('chunks stored under another generation are never read', () => {
  const { gas, cache, events } = loadGas({ sheets: { Data: dataRows() } });
  get(gas, {});
  get(gas, {}); // cached now
  const reads = () => events.filter(e => e === 'read:Data').length;
  const before = reads();
  get(gas, {});
  assert.equal(reads(), before, 'served from cache under the current generation');

  cache.store.set('kakeibo_main_gen', 'other-generation');
  cache.store.set('kakeibo_main_data_other-generation_chunks', '1');
  cache.store.set('kakeibo_main_data_other-generation_0', JSON.stringify([{ id: 'planted' }]));
  cache.store.set('kakeibo_main_gen', 'another-generation');
  const result = get(gas, {});
  assert.equal(result[0].id, 'msg-1');
  assert.equal(reads(), before + 1);
});

test('a missing generation key is recreated before reading and old chunks are not trusted', () => {
  const { gas, cache, events } = loadGas({ sheets: { Data: dataRows() } });
  const reads = () => events.filter(e => e === 'read:Data').length;
  get(gas, {});
  const firstGen = genOf(cache, 'main');
  assert.ok(firstGen, 'the first read creates the generation');
  assert.ok(events.indexOf('read:Data') > -1);
  get(gas, {});
  assert.equal(reads(), 1, 'cached under the created generation');

  cache.store.delete('kakeibo_main_gen'); // evicted while chunks survive
  assert.equal(get(gas, {})[0].id, 'msg-1');
  assert.equal(reads(), 2, 'chunks of a lost generation are not trusted');
  assert.notEqual(genOf(cache, 'main'), firstGen);
  get(gas, {});
  assert.equal(reads(), 2);
});

test('every clear path rotates the generation of the affected source only', () => {
  const sheets = {
    Data: dataRows(), Config: [['支払い先', '分類']], Fixed: fixedRows(),
    Yahoo_Data: [[...DATA_HEADER]], Yahoo_Config: [['支払い先', '分類']], Yahoo_Fixed: [[...FIXED_HEADER], ['Expense', 'Daily', 100, new Date().getDate(), '固定費']],
  };
  const { gas, cache } = loadGas({ sheets, gmail: jcbGmail('jcb-gen') });
  get(gas, {});
  get(gas, { source: 'yahoo' });
  const snapshot = () => ({ main: genOf(cache, 'main'), yahoo: genOf(cache, 'yahoo') });
  let previous = snapshot();
  assert.ok(previous.main && previous.yahoo && previous.main !== previous.yahoo);

  const expectRotation = (label, main, yahoo) => {
    const now = snapshot();
    assert.equal(now.main !== previous.main, main, `${label}: main generation`);
    assert.equal(now.yahoo !== previous.yahoo, yahoo, `${label}: yahoo generation`);
    previous = now;
  };

  post(gas, { action: 'addTransaction', date: '2026/07/05', merchant: 'X', amount: 100, category: '食費' });
  expectRotation('addTransaction main', true, false);
  post(gas, { action: 'addFixedCost', source: 'yahoo', type: 'Expense', name: 'Gym', amount: 5000, day: 1, category: 'その他' });
  expectRotation('addFixedCost yahoo', false, true);
  post(gas, { action: 'updateCategory', merchant: 'Store A', category: 'カフェ' });
  expectRotation('updateCategory', true, true);
  gas.processFixedCostsForSource('yahoo');
  expectRotation('processFixedCosts yahoo', false, true);
  gas.extractJcbEmails();
  expectRotation('JCB import', false, true);
});

// ---------------------------------------------------------------- clearCache ordering and failures

test('clearCache flushes the sheet before rotating the generation', () => {
  const { gas, events } = loadGas({ sheets: { Data: dataRows() } });
  post(gas, { action: 'addTransaction', date: '2026/07/05', merchant: 'X', amount: 100, category: '食費' });
  const write = events.indexOf('write:Data');
  const rotate = events.indexOf('cache:put:kakeibo_main_gen');
  const flushBeforeRotate = events.slice(write, rotate).includes('flush');
  assert.ok(write !== -1 && rotate > write);
  assert.ok(flushBeforeRotate, `expected flush between the write and the generation rotation: ${events.join(', ')}`);
});

test('a cache invalidation failure after a successful write still reports success and drops current chunks', () => {
  const { gas, cache, sheets, events } = loadGas({ sheets: { Data: dataRows() } });
  get(gas, {});
  get(gas, {}); // cached under the current generation
  assert.ok([...cache.store.keys()].some(key => key.endsWith('_chunks')));

  cache.failGenPut = true;
  const result = post(gas, { action: 'addTransaction', date: '2026/07/05', merchant: 'Once', amount: 100, category: '食費' });
  assert.equal(result.success, true, 'the row was written; reporting failure would make the UI resend it');
  assert.equal(sheets.Data.rows.filter(row => row[1] === 'Once').length, 1);
  assert.ok(events.some(e => e.startsWith('warn:') && e.includes('rotation failed')), 'the invalidation failure is logged');
  assert.ok(![...cache.store.keys()].some(key => key.endsWith('_chunks')), 'fallback removes the current generation chunks');
  assert.equal(get(gas, {}).length, 2, 'the next read sees the new row');

  cache.failRemoveAll = true;
  const second = post(gas, { action: 'addTransaction', date: '2026/07/06', merchant: 'Twice', amount: 100, category: '食費' });
  assert.equal(second.success, true, 'even a failed fallback does not turn a write into an error');
});

test('trigger writes survive a cache invalidation failure', () => {
  const { gas, cache, sheets } = loadGas({ sheets: { Yahoo_Data: [[...DATA_HEADER]], Yahoo_Config: [['支払い先', '分類']] }, gmail: jcbGmail('jcb-cachefail') });
  cache.failGenPut = true;
  cache.failRemoveAll = true;
  assert.doesNotThrow(() => gas.extractJcbEmails());
  assert.equal(sheets.Yahoo_Data.rows.length, 2);
});

// ---------------------------------------------------------------- 4-3 deleted mail rows stay deleted

function rakutenGmail(messageId, body = '利用日: 2026/07/03\n利用先: SYNTH MART\n利用金額: 1,200円\n') {
  const message = { getId: () => messageId, getSubject: () => 'カード利用のお知らせ', getPlainBody: () => body };
  return { search: () => [{}], getMessagesForThreads: () => [[message]] };
}

test('an imported mail is recorded in Import_Log, so a row the user deleted is not imported again', () => {
  const { gas, sheets } = loadGas({ sheets: { Data: [[...DATA_HEADER]], Config: [['支払い先', '分類']] }, gmail: rakutenGmail('a1b2c3') });
  gas.extractRakutenEmails();
  assert.equal(sheets.Data.rows.length, 2);
  assert.deepEqual(sheets.Import_Log.rows[0], ['source', 'id', 'processedAt']);
  assert.deepEqual(sheets.Import_Log.rows.slice(1).map(r => [r[0], r[1]]), [['main', 'a1b2c3']]);

  sheets.Data.rows.splice(1, 1); // the user deletes the imported row
  gas.extractRakutenEmails(); // the mail is still within newer_than:5d
  assert.equal(sheets.Data.rows.length, 1, 'the deleted row is not revived');
  assert.equal(sheets.Import_Log.rows.length, 2, 'the id is logged once');
});

test('rows imported before Import_Log existed are logged on the next run (deleting them later does not revive them)', () => {
  const yahooData = [[...DATA_HEADER], ['2026/07/03', 'TEST SHOP', 1234, '未分類', 'jcb-old', 'ts', 'Expense']];
  const { gas, sheets } = loadGas({ sheets: { Yahoo_Data: yahooData, Yahoo_Config: [['支払い先', '分類']] }, gmail: jcbGmail('jcb-old') });
  gas.extractJcbEmails();
  assert.equal(sheets.Yahoo_Data.rows.length, 2, 'nothing added');
  assert.deepEqual(sheets.Import_Log.rows.slice(1).map(r => [r[0], r[1]]), [['yahoo', 'jcb-old']]);
  sheets.Yahoo_Data.rows.splice(1, 1);
  gas.extractJcbEmails();
  assert.equal(sheets.Yahoo_Data.rows.length, 1);
});

test('Import_Log entries are per source: an id logged for main never blocks yahoo (and the reverse)', () => {
  const { gas, sheets } = loadGas({
    sheets: {
      Yahoo_Data: [[...DATA_HEADER]], Yahoo_Config: [['支払い先', '分類']],
      Import_Log: [['source', 'id', 'processedAt'], ['main', 'jcb-shared', 'ts']],
    },
    gmail: jcbGmail('jcb-shared'),
  });
  gas.extractJcbEmails();
  assert.equal(sheets.Yahoo_Data.rows.length, 2, 'the main entry does not count for yahoo');
  assert.deepEqual(sheets.Import_Log.rows.slice(1).map(r => [r[0], r[1]]), [['main', 'jcb-shared'], ['yahoo', 'jcb-shared']]);
});

test('Import_Log is created and written only inside the script lock; a busy run writes nothing', () => {
  const ok = loadGas({ sheets: { Yahoo_Data: [[...DATA_HEADER]], Yahoo_Config: [['支払い先', '分類']] }, gmail: jcbGmail('jcb-lock') });
  ok.gas.extractJcbEmails();
  const logWrites = ok.events.map((e, i) => [e, i]).filter(([e]) => e === 'write:Import_Log');
  assert.ok(logWrites.length > 0);
  for (const [, i] of logWrites) assert.ok(i > ok.events.indexOf('lock:acquired') && i < ok.events.indexOf('lock:released'));

  const busy = loadGas({ sheets: { Yahoo_Data: [[...DATA_HEADER]], Yahoo_Config: [['支払い先', '分類']] }, gmail: jcbGmail('jcb-busy'), lockAvailable: false });
  busy.gas.extractJcbEmails();
  assert.equal(busy.sheets.Import_Log, undefined);
});

// ---------------------------------------------------------------- 7-5 mail parsing

test('Rakuten mails: the tabular and the labelled formats are parsed; a mail without transactions adds nothing', () => {
  const { gas } = loadGas();
  assert.deepEqual(JSON.parse(JSON.stringify(gas.parseEmailBody('2026/07/01 SYNTH STORE 1,500円'))), [
    { date: '2026/07/01', merchant: 'SYNTH STORE', amount: 1500 },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(gas.parseEmailBody('利用日: 2026/07/02\n利用先: SYNTH CAFE\n利用金額: 480円\n'))), [
    { date: '2026/07/02', merchant: 'SYNTH CAFE', amount: 480 },
  ]);
  assert.equal(gas.parseEmailBody('ご利用ありがとうございます').length, 0);

  const empty = loadGas({ sheets: { Data: [[...DATA_HEADER]], Config: [['支払い先', '分類']] }, gmail: rakutenGmail('nothing', 'お知らせのみ') });
  empty.gas.extractRakutenEmails();
  assert.equal(empty.sheets.Data.rows.length, 1);
  assert.equal(empty.sheets.Import_Log, undefined, 'a mail that produced no rows is not logged (a later parser fix can still import it)');
});

test('JCB mails: date, amount and merchant are read; a mail missing a field is ignored', () => {
  const { gas } = loadGas();
  const body = '【ご利用日時(日本時間)】 2026/07/03 12:00\n【ご利用金額】 12,345円\n【ご利用先】 SYNTH SHOP\n';
  assert.deepEqual(JSON.parse(JSON.stringify(gas.parseJcbBody(body))), [{ date: '2026/07/03', merchant: 'SYNTH SHOP', amount: 12345 }]);
  assert.equal(gas.parseJcbBody('【ご利用金額】 100円\n【ご利用先】 X').length, 0);
});

test('a mail with several transactions imports all of them once; re-running adds nothing', () => {
  const body = '2026/07/01 SYNTH A 100円\n2026/07/02 SYNTH B 200円\n';
  const { gas, sheets } = loadGas({ sheets: { Data: [[...DATA_HEADER]], Config: [['支払い先', '分類'], ['synth b', 'カフェ']] }, gmail: rakutenGmail('multi', body) });
  gas.extractRakutenEmails();
  gas.extractRakutenEmails();
  assert.deepEqual(sheets.Data.rows.slice(1).map(r => [r[1], r[2], r[3], r[4]]), [['SYNTH A', 100, '未分類', 'multi'], ['SYNTH B', 200, 'カフェ', 'multi']]);
  assert.equal(sheets.Import_Log.rows.length, 2, 'one log row per mail');
});

// ---------------------------------------------------------------- 6-1 / 7-5 fixed costs

const fixedFor = (...entries) => [[...FIXED_HEADER], ...entries.map(([name, day, type = 'Expense']) => [type, name, 1000, day, '固定費'])];
const addedRows = (sheets) => sheets.Data.rows.slice(1).map(r => [r[0], r[1], r[4]]);

test('a fixed cost on day 29-31 is added on the last day of a shorter month', () => {
  const { gas, sheets } = loadGas({ sheets: { Data: [[...DATA_HEADER]], Fixed: fixedFor(['Rent', 31], ['Club', 29]) } });
  gas.processFixedCostsForSource('main', new Date(2026, 1, 27)); // 2026-02 has 28 days
  assert.equal(sheets.Data.rows.length, 1, 'not due yet');
  gas.processFixedCostsForSource('main', new Date(2026, 1, 28));
  assert.deepEqual(addedRows(sheets), [
    ['2026/02/28', 'Rent', 'fixed_202602_Rent_main'],
    ['2026/02/28', 'Club', 'fixed_202602_Club_main'],
  ]);
  gas.processFixedCostsForSource('main', new Date(2026, 1, 28));
  assert.equal(sheets.Data.rows.length, 3, 'a second run the same day adds nothing');
});

test('days the trigger missed are caught up later in the month, dated on their due day; never before the catch-up start', () => {
  const { gas, sheets } = loadGas({ sheets: { Data: [[...DATA_HEADER]], Fixed: fixedFor(['Early', 3], ['Phone', 7], ['Gym', 10], ['Later', 20]) } });
  gas.processFixedCostsForSource('main', new Date(2026, 6, 5)); // first run: only today, starts catch-up
  assert.equal(sheets.Data.rows.length, 1, 'day 3 (before the first run) is not added');
  gas.processFixedCostsForSource('main', new Date(2026, 6, 12)); // runs on 7..11 were missed
  assert.deepEqual(addedRows(sheets), [
    ['2026/07/07', 'Phone', 'fixed_202607_Phone_main'],
    ['2026/07/10', 'Gym', 'fixed_202607_Gym_main'],
  ]);
  gas.processFixedCostsForSource('main', new Date(2026, 7, 4)); // next month: from the 1st
  assert.deepEqual(addedRows(sheets).slice(2), [['2026/08/03', 'Early', 'fixed_202608_Early_main']]);
});

test('a fixed-cost row the user deleted is not added again by the catch-up', () => {
  const { gas, sheets } = loadGas({ sheets: { Data: [[...DATA_HEADER]], Fixed: fixedFor(['Rent', 10]) } });
  gas.processFixedCostsForSource('main', new Date(2026, 6, 10));
  assert.equal(sheets.Data.rows.length, 2);
  sheets.Data.rows.splice(1, 1);
  gas.processFixedCostsForSource('main', new Date(2026, 6, 11));
  assert.equal(sheets.Data.rows.length, 1);
  assert.ok(sheets.Import_Log.rows.some(r => r[0] === 'main' && r[1] === 'fixed_202607_Rent_main'));
});

test('a row added before Import_Log existed is recorded, not duplicated, and invalid days are ignored', () => {
  const data = [[...DATA_HEADER], ['2026/07/10', 'Rent', 1000, '固定費', 'fixed_202607_Rent_main', 'ts', 'Expense']];
  const { gas, sheets } = loadGas({ sheets: { Data: data, Fixed: fixedFor(['Rent', 10], ['Zero', 0], ['Text', 'abc'], ['Big', 32]) } });
  gas.processFixedCostsForSource('main', new Date(2026, 6, 10));
  assert.equal(sheets.Data.rows.length, 2);
  assert.ok(sheets.Import_Log.rows.some(r => r[1] === 'fixed_202607_Rent_main'));
});

test('fixed costs of one source never touch another source (Import_Log is per source)', () => {
  const { gas, sheets } = loadGas({
    sheets: {
      Data: [[...DATA_HEADER]], Fixed: fixedFor(['Rent', 10]),
      Yahoo_Data: [[...DATA_HEADER]], Yahoo_Fixed: fixedFor(['Rent', 10]),
    },
  });
  gas.processFixedCostsForSource('main', new Date(2026, 6, 10));
  gas.processFixedCostsForSource('yahoo', new Date(2026, 6, 10));
  assert.deepEqual(addedRows(sheets), [['2026/07/10', 'Rent', 'fixed_202607_Rent_main']]);
  assert.deepEqual(sheets.Yahoo_Data.rows.slice(1).map(r => r[4]), ['fixed_202607_Rent_yahoo']);
});

// ---------------------------------------------------------------- 6-10 category learning

test('category learning prefers the longest matching keyword; ties keep the first rule; no match is 未分類', () => {
  const { gas } = loadGas();
  const map = [
    { keyword: 'SYNTH', category: '食費' },
    { keyword: 'synth prime', category: 'サブスク' },
    { keyword: 'MART', category: '日用品' },
    { keyword: 'CAFE', category: 'カフェ' },
  ];
  assert.equal(gas.determineCategory('SYNTH PRIME 月額', map), 'サブスク', 'the later, more specific rule wins');
  assert.equal(gas.determineCategory('SYNTH STORE', map), '食費');
  assert.equal(gas.determineCategory('CAFE MART', map), '日用品', 'same length: the first row');
  assert.equal(gas.determineCategory('OTHER', map), '未分類');
  assert.equal(gas.determineCategory('ＳＹＮＴＨ　ＰＲＩＭＥ', map), 'サブスク', 'NFKC normalization still applies');
});

// ---------------------------------------------------------------- 7-2 formula injection and validation

const sheetsForWrites = () => ({
  Data: dataRows(), Config: [['支払い先', '分類']], Fixed: fixedRows(),
  Yahoo_Data: [[...DATA_HEADER]], Yahoo_Config: [['支払い先', '分類']],
});

test('values starting with = + - @ are written as text (leading apostrophe) on every write path', () => {
  const { gas, sheets } = loadGas({ sheets: sheetsForWrites() });
  assert.equal(post(gas, { action: 'addTransaction', date: '2026/07/05', merchant: '=HYPERLINK("x")', amount: 100, category: '+cat' }).success, true);
  const added = sheets.Data.rows.at(-1);
  assert.equal(added[1], `'=HYPERLINK("x")`);
  assert.equal(added[3], "'+cat");
  assert.equal(added[2], 100);

  assert.equal(post(gas, { action: 'addFixedCost', type: 'Expense', name: '@name', amount: 5000, day: 1, category: '-x' }).success, true);
  assert.deepEqual(sheets.Fixed.rows.at(-1), ['Expense', "'@name", 5000, 1, "'-x"]);

  assert.equal(post(gas, { action: 'updateTransaction', id: 'msg-1', currentDate: '2026/07/01', currentMerchant: 'Store A', currentAmount: 1000, merchant: '=1+1', category: '@c' }).success, true);
  assert.equal(sheets.Data.rows[1][1], "'=1+1");
  assert.equal(sheets.Data.rows[1][3], "'@c");

  assert.equal(post(gas, { action: 'updateCategory', merchant: '-SHOP', category: '=cat' }).success, true);
  assert.deepEqual(sheets.Config.rows.at(-1), ["'-SHOP", "'=cat"]);
  assert.equal(post(gas, { action: 'addTransaction', date: '2026/07/05', merchant: 'Plain 店', amount: 1, category: '食費' }).success, true);
  assert.equal(sheets.Data.rows.at(-1)[1], 'Plain 店', 'ordinary values are unchanged');
});

test('imported mail rows and fixed costs are protected too', () => {
  const mail = loadGas({ sheets: { Data: [[...DATA_HEADER]], Config: [['支払い先', '分類']] }, gmail: rakutenGmail('inj', '利用日: 2026/07/03\n利用先: =EVIL()\n利用金額: 100円\n') });
  mail.gas.extractRakutenEmails();
  assert.equal(mail.sheets.Data.rows[1][1], "'=EVIL()");

  const fixed = loadGas({ sheets: { Data: [[...DATA_HEADER]], Fixed: [[...FIXED_HEADER], ['Expense', '=NAME', 100, 10, '+cat']] } });
  fixed.gas.processFixedCostsForSource('main', new Date(2026, 6, 10));
  assert.equal(fixed.sheets.Data.rows[1][1], "'=NAME");
  assert.equal(fixed.sheets.Data.rows[1][3], "'+cat");
  assert.equal(fixed.sheets.Data.rows[1][4], 'fixed_202607_=NAME_main', 'the id keeps its legacy format');
});

test('addTransaction and addFixedCost reject invalid input with a clear error and write nothing', () => {
  const base = { action: 'addTransaction', date: '2026/07/05', merchant: 'X', amount: 100, category: '食費' };
  const cases = [
    [{ date: '2026/02/30' }, 'Invalid transaction date'], [{ date: 'yesterday' }, 'Invalid transaction date'], [{ date: undefined }, 'Invalid transaction date'],
    [{ amount: 0 }, 'Invalid amount'], [{ amount: -5 }, 'Invalid amount'], [{ amount: 'abc' }, 'Invalid amount'], [{ amount: '' }, 'Invalid amount'], [{ amount: null }, 'Invalid amount'],
    [{ merchant: '' }, 'Invalid merchant'], [{ merchant: '   ' }, 'Invalid merchant'], [{ merchant: 'x'.repeat(201) }, 'Invalid merchant'],
    [{ type: 'Refund' }, 'Invalid type'], [{ category: 5 }, 'Invalid category'],
  ];
  for (const [override, error] of cases) {
    const { gas, sheets } = loadGas({ sheets: sheetsForWrites() });
    assert.deepEqual(post(gas, { ...base, ...override }), { error }, JSON.stringify(override));
    assert.equal(sheets.Data.rows.length, 2);
  }
  const { gas, sheets } = loadGas({ sheets: sheetsForWrites() });
  assert.equal(post(gas, { ...base, date: '2026-7-5', amount: '1200', type: 'Income', category: '' }).success, true);
  assert.deepEqual(sheets.Data.rows.at(-1).slice(0, 4).concat(sheets.Data.rows.at(-1)[6]), ['2026/07/05', 'X', 1200, '未分類', 'Income']);

  const fixedBase = { action: 'addFixedCost', type: 'Expense', name: 'Gym', amount: 5000, day: 1, category: 'その他' };
  for (const [override, error] of [[{ day: 0 }, 'Invalid day'], [{ day: 32 }, 'Invalid day'], [{ day: '1.5' }, 'Invalid day'], [{ amount: 0 }, 'Invalid amount'], [{ name: '' }, 'Invalid name'], [{ type: 'x' }, 'Invalid type']]) {
    const loaded = loadGas({ sheets: sheetsForWrites() });
    assert.deepEqual(post(loaded.gas, { ...fixedBase, ...override }), { error }, JSON.stringify(override));
    assert.equal(loaded.sheets.Fixed.rows.length, 4);
  }
  const fixedOk = loadGas({ sheets: sheetsForWrites() });
  assert.equal(post(fixedOk.gas, { ...fixedBase, amount: '5000', day: '27' }).success, true, 'the UI sends strings');
  assert.deepEqual(fixedOk.sheets.Fixed.rows.at(-1), ['Expense', 'Gym', 5000, 27, 'その他']);
});

test('updateCategory rejects an empty merchant or category', () => {
  const { gas, sheets } = loadGas({ sheets: sheetsForWrites() });
  assert.deepEqual(post(gas, { action: 'updateCategory', merchant: '', category: '食費' }), { error: 'Invalid merchant' });
  assert.deepEqual(post(gas, { action: 'updateCategory', merchant: 'Store A', category: '' }), { error: 'Invalid category' });
  assert.equal(sheets.Config.rows.length, 1);
});

// ---------------------------------------------------------------- review follow-ups (2026-12-09)

test('fixed costs: a cost added or renamed after its day has passed is not back-dated; a same-day re-run still adds today\'s', () => {
  const fixed = fixedFor(['Rent', 1]);
  const { gas, sheets, props } = loadGas({ sheets: { Data: [[...DATA_HEADER]], Fixed: fixed } });
  gas.processFixedCostsForSource('main', new Date(2026, 11, 1));
  assert.equal(props.FIXED_COSTS_DONE_MAIN, '20261201');
  gas.processFixedCostsForSource('main', new Date(2026, 11, 20));
  fixed.push(['Expense', 'Gym', 1000, 5, '固定費']); // added on 12/20, due on the 5th
  fixed[1][1] = '家賃'; // renamed on 12/20: a new id
  gas.processFixedCostsForSource('main', new Date(2026, 11, 21));
  assert.deepEqual(addedRows(sheets), [['2026/12/01', 'Rent', 'fixed_202612_Rent_main']], 'no 12/05 Gym, no second rent');
  fixed.push(['Expense', 'Today', 1000, 21, '固定費']); // added after today's run, due today
  gas.processFixedCostsForSource('main', new Date(2026, 11, 21));
  assert.deepEqual(addedRows(sheets).slice(1), [['2026/12/21', 'Today', 'fixed_202612_Today_main']]);
  gas.processFixedCostsForSource('main', new Date(2027, 0, 6)); // next month: from the 1st
  assert.deepEqual(addedRows(sheets).slice(2).map(r => r[2]), ['fixed_202701_家賃_main', 'fixed_202701_Gym_main']);
});

test('fixed costs: a run that could not take the lock does not advance the processed day, so the next run catches up', () => {
  const { gas, sheets, props } = loadGas({ sheets: { Data: [[...DATA_HEADER]], Fixed: fixedFor(['Phone', 7]) }, properties: { FIXED_COSTS_DONE_MAIN: '20260705' } });
  gas.processFixedCostsForSource('main', new Date(2026, 6, 6));
  assert.equal(props.FIXED_COSTS_DONE_MAIN, '20260706');
  const busy = loadGas({ sheets: { Data: [[...DATA_HEADER]], Fixed: fixedFor(['Phone', 7]) }, properties: { FIXED_COSTS_DONE_MAIN: '20260706' }, lockAvailable: false });
  busy.gas.processFixedCostsForSource('main', new Date(2026, 6, 7));
  assert.equal(busy.props.FIXED_COSTS_DONE_MAIN, '20260706');
  assert.equal(sheets.Data.rows.length, 1);
});

test('a failed Data write records nothing in Import_Log and does not advance the processed day (no silent loss)', () => {
  const mail = loadGas({ sheets: { Yahoo_Data: [[...DATA_HEADER]], Yahoo_Config: [['支払い先', '分類']] }, gmail: jcbGmail('jcb-fail') });
  const realGetRange = mail.sheets.Yahoo_Data.getRange;
  mail.sheets.Yahoo_Data.getRange = (...args) => ({ ...realGetRange(...args), setValues: () => { throw new Error('Service error'); } });
  assert.throws(() => mail.gas.extractJcbEmails(), /Service error/);
  assert.ok(!(mail.sheets.Import_Log?.rows || []).some(r => r[1] === 'jcb-fail'), 'the mail is retried by the next run');

  const fixed = loadGas({ sheets: { Data: [[...DATA_HEADER]], Fixed: fixedFor(['Rent', 10]) }, properties: { FIXED_COSTS_DONE_MAIN: '20260709' } });
  const dataRange = fixed.sheets.Data.getRange;
  fixed.sheets.Data.getRange = (...args) => ({ ...dataRange(...args), setValues: () => { throw new Error('Service error'); } });
  assert.throws(() => fixed.gas.processFixedCostsForSource('main', new Date(2026, 6, 10)), /Service error/);
  assert.equal(fixed.props.FIXED_COSTS_DONE_MAIN, '20260709');
  assert.ok(!(fixed.sheets.Import_Log?.rows || []).some(r => r[1] === 'fixed_202607_Rent_main'));
});

test('every id appended to Import_Log is formatted as plain text (all-digit Gmail ids stay strings)', () => {
  const { gas, events } = loadGas({ sheets: { Yahoo_Data: [[...DATA_HEADER]], Yahoo_Config: [['支払い先', '分類']], Import_Log: [['source', 'id', 'processedAt']] }, gmail: jcbGmail('1234567890123456') });
  gas.extractJcbEmails();
  const format = events.indexOf('format:Import_Log:2:@');
  assert.ok(format !== -1, events.join(','));
  assert.ok(format < events.lastIndexOf('write:Import_Log'));
});

test('updateCategory matches a merchant cell that the sheet reads as a number', () => {
  const data = [[...DATA_HEADER], ['2026/07/01', 7110, 500, '未分類', 'msg-n', 'ts', 'Expense']];
  const { gas, sheets } = loadGas({ sheets: { Data: data, Config: [['支払い先', '分類']], Yahoo_Data: [[...DATA_HEADER]], Yahoo_Config: [['支払い先', '分類']] } });
  assert.equal(post(gas, { action: 'updateCategory', merchant: '7110', category: '食費' }).success, true);
  assert.equal(sheets.Data.rows[1][3], '食費');
});
