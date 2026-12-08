import type { Expense } from './api';

export type StatisticsPeriod = { mode: 'all' } | { mode: 'year'; year: number } | { mode: 'month'; month: string };
export interface StatisticsPoint {
    key: string;
    income: number;
    expense: number;
    balance: number;
    cumulative: number;
}
export interface SearchFilters {
    keyword?: string;
    startDate?: string;
    endDate?: string;
    category?: string;
    minAmount?: string;
    maxAmount?: string;
}

// The one income/expense rule (AGENTS.md): only Type === "Income" is income,
// every other row (Expense, empty, anything else) is an expense (7-3).
export function isIncome(item: Pick<Expense, 'type'>): boolean {
    return item.type === 'Income';
}

export interface IncomeExpenseSummary { income: number; expense: number; balance: number }

export function summarizeIncomeExpense(items: Expense[]): IncomeExpenseSummary {
    let income = 0;
    let expense = 0;
    for (const item of items) {
        if (isIncome(item)) income += item.amount;
        else expense += item.amount;
    }
    return { income, expense, balance: income - expense };
}

// Rows per month key 'YYYY/MM' (rows come normalized: date 'YYYY/MM/DD')
export function groupByMonth(items: Expense[]): Record<string, Expense[]> {
    const grouped: Record<string, Expense[]> = {};
    for (const item of items) {
        const key = item.date.substring(0, 7);
        (grouped[key] ||= []).push(item);
    }
    return grouped;
}

// Compare calendar dates without local timezone / UTC conversion shifts.
export function dateKey(value: string): string | null {
    const match = /^(\d{4})[/-](\d{2})[/-](\d{2})$/.exec(value);
    if (!match) return null;
    const [, y, m, d] = match;
    const date = new Date(`${y}-${m}-${d}T00:00:00Z`);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== `${y}-${m}-${d}`) return null;
    return `${y}-${m}-${d}`;
}

// Rows as the sheet may hold them after a hand edit (IMPROVEMENTS 6-2):
// "1,200" / "¥1,200" amounts, numbers as merchants, empty or impossible dates.
// Returns well-typed rows sorted by date (newest first). A row without a real
// date or a finite amount is dropped: it cannot be placed in a month or
// summed, and would crash totals and the search.
export function normalizeExpenses(raw: unknown): Expense[] {
    if (!Array.isArray(raw)) return [];
    const rows: Expense[] = [];
    for (const value of raw) {
        if (!value || typeof value !== 'object') continue;
        const item = value as Record<string, unknown>;
        const date = normalizeDate(item.date);
        const amount = toAmount(item.amount);
        if (!date || amount === null) continue;
        const row: Expense = {
            date,
            merchant: toText(item.merchant),
            amount,
            category: toText(item.category),
            type: item.type === 'Income' ? 'Income' : 'Expense',
        };
        if (item.id !== undefined && item.id !== null && item.id !== '') row.id = String(item.id);
        if (typeof item.rowId === 'string' && item.rowId) row.rowId = item.rowId;
        rows.push(row);
    }
    return rows.sort((a, b) => b.date.localeCompare(a.date));
}

function toText(value: unknown): string {
    return value === undefined || value === null ? '' : String(value);
}

function toAmount(value: unknown): number | null {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value !== 'string') return null;
    const text = value.normalize('NFKC').replace(/[,\s¥円]/g, '');
    if (!/^-?\d+(\.\d+)?$/.test(text)) return null;
    return Number(text);
}

// 'YYYY/M/D' or 'YYYY-MM-DD' (optionally with a time) -> 'YYYY/MM/DD', or null
function normalizeDate(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const match = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:[ T].*)?$/.exec(value.trim());
    if (!match) return null;
    const key = dateKey(`${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`);
    return key ? key.replace(/-/g, '/') : null;
}

export function aggregateExpenses(expenses: Expense[], period: StatisticsPeriod) {
    const totals = { income: 0, expense: 0, balance: 0 };
    const rows = expenses.flatMap(item => {
        const date = dateKey(item.date);
        return date ? [{ item, date }] : [];
    });
    let start: string;
    let end: string;
    if (period.mode === 'all') {
        const dates = rows.map(row => row.date).sort();
        if (!dates.length) return { points: [], totals };
        start = dates[0].slice(0, 7) + '-01';
        end = dates[dates.length - 1];
    } else if (period.mode === 'year') {
        if (!Number.isInteger(period.year) || period.year < 1 || period.year > 9999) return { points: [], totals };
        start = `${String(period.year).padStart(4, '0')}-01-01`;
        end = start.slice(0, 4) + '-12-31';
    } else {
        start = period.month + '-01';
        if (!dateKey(start)) return { points: [], totals };
        const last = new Date(`${start}T00:00:00Z`);
        last.setUTCMonth(last.getUTCMonth() + 1, 0);
        end = last.toISOString().slice(0, 10);
    }
    const grouped = new Map<string, StatisticsPoint>();
    const cursor = new Date(`${start}T00:00:00Z`);
    const endTime = new Date(`${end}T00:00:00Z`).getTime();
    while (cursor.getTime() <= endTime) {
        const key = cursor.toISOString().slice(0, period.mode === 'month' ? 10 : 7);
        grouped.set(key, { key, income: 0, expense: 0, balance: 0, cumulative: 0 });
        if (period.mode === 'month') cursor.setUTCDate(cursor.getUTCDate() + 1);
        else cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
    for (const { item, date } of rows) {
        const point = grouped.get(date.slice(0, period.mode === 'month' ? 10 : 7));
        if (point) point[isIncome(item) ? 'income' : 'expense'] += item.amount;
    }
    let cumulative = 0;
    const points = [...grouped.values()].map(point => {
        totals.income += point.income;
        totals.expense += point.expense;
        point.balance = point.income - point.expense;
        cumulative += point.balance;
        return { ...point, cumulative };
    });
    totals.balance = totals.income - totals.expense;
    return { points, totals };
}

export interface CategoryTotal {
    category: string;
    amount: number;
    share: number;
}

const inPeriod = (date: string, period: StatisticsPeriod) => period.mode === 'all'
    || (period.mode === 'year' ? Number(date.slice(0, 4)) === period.year : date.startsWith(period.month + '-'));

// Expense totals per category for the selected period, largest first.
export function aggregateCategories(expenses: Expense[], period: StatisticsPeriod): CategoryTotal[] {
    const sums = new Map<string, number>();
    for (const item of expenses) {
        const date = dateKey(item.date);
        if (isIncome(item) || !date || !inPeriod(date, period)) continue;
        const category = item.category || '未分類';
        sums.set(category, (sums.get(category) || 0) + item.amount);
    }
    const total = [...sums.values()].reduce((sum, value) => sum + value, 0);
    return [...sums].map(([category, amount]) => ({ category, amount, share: total ? amount / total : 0 }))
        .sort((a, b) => b.amount - a.amount || a.category.localeCompare(b.category));
}

// Expense totals per category and year (years descending, categories by overall total).
export function categoryExpensesByYear(expenses: Expense[]) {
    const sums = new Map<string, Map<number, number>>();
    const yearSet = new Set<number>();
    for (const item of expenses) {
        const date = dateKey(item.date);
        if (isIncome(item) || !date) continue;
        const year = Number(date.slice(0, 4));
        const category = item.category || '未分類';
        yearSet.add(year);
        const byYear = sums.get(category) || new Map<number, number>();
        byYear.set(year, (byYear.get(year) || 0) + item.amount);
        sums.set(category, byYear);
    }
    const years = [...yearSet].sort((a, b) => b - a);
    const rows = [...sums].map(([category, byYear]) => ({
        category,
        amounts: years.map(year => byYear.get(year) || 0),
        total: [...byYear.values()].reduce((sum, value) => sum + value, 0),
    })).sort((a, b) => b.total - a.total || a.category.localeCompare(b.category));
    const yearTotals = years.map((_, index) => rows.reduce((sum, row) => sum + row.amounts[index], 0));
    return { years, rows, yearTotals };
}

// The rows of a dashboard category: expenses only, like the chart they come
// from (an income category with the same name, e.g. その他, is not mixed in)
export function expensesInCategory(expenses: Expense[], category: string): Expense[] {
    return expenses.filter(item => !isIncome(item) && (item.category || '未分類') === category);
}

// Optimistic merchant-wide category change: every row with this merchant
// (the GAS updateCategory rewrites them all). Same array when nothing changes.
export function applyMerchantCategory(expenses: Expense[], merchant: string, category: string): Expense[] {
    let changed = false;
    const next = expenses.map(item => {
        if (item.merchant !== merchant || item.category === category) return item;
        changed = true;
        return { ...item, category };
    });
    return changed ? next : expenses;
}

const normalize = (value: string) => value.normalize('NFKC').trim().toLowerCase();
export const expenseCategories = (expenses: Expense[]) => [...new Set(expenses
    .filter(item => !isIncome(item)).map(item => item.category || '未分類'))].sort();

export function searchExpenses(expenses: Expense[], filters: SearchFilters) {
    const errors: Partial<Record<keyof SearchFilters, string>> = {};
    for (const field of ['startDate', 'endDate'] as const) {
        if (filters[field] && !dateKey(filters[field])) errors[field] = '正しい日付を入力してください';
    }
    if (filters.startDate && filters.endDate && filters.startDate > filters.endDate) {
        errors.endDate = '終了日は開始日以降にしてください';
    }
    for (const field of ['minAmount', 'maxAmount'] as const) {
        const value = filters[field];
        if (value !== undefined && value !== '' && (!/^\d+(\.\d+)?$/.test(value) || !Number.isFinite(Number(value)))) {
            errors[field] = '0以上の正しい金額を入力してください';
        }
    }
    if (filters.minAmount && filters.maxAmount && Number(filters.minAmount) > Number(filters.maxAmount)) {
        errors.maxAmount = '最大金額は最小金額以上にしてください';
    }
    if (Object.keys(errors).length) return { items: [], total: 0, errors };
    const keyword = normalize(filters.keyword || '');
    const items = expenses.filter(item => {
        if (isIncome(item)) return false;
        const date = dateKey(item.date);
        return normalize(item.merchant).includes(keyword)
            && (!filters.startDate || (date !== null && date >= filters.startDate))
            && (!filters.endDate || (date !== null && date <= filters.endDate))
            && (!filters.category || (item.category || '未分類') === filters.category)
            && (!filters.minAmount || item.amount >= Number(filters.minAmount))
            && (!filters.maxAmount || item.amount <= Number(filters.maxAmount));
    }).sort((a, b) => (dateKey(b.date) || '').localeCompare(dateKey(a.date) || ''));
    return { items, total: items.reduce((sum, item) => sum + item.amount, 0), errors };
}
