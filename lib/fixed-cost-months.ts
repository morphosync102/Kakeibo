// Fixed-cost target months (GAS: Fixed column F `Months`, getFixedCosts
// `months`). [] = every month; null = a sheet value GAS cannot read (that row
// is never added); undefined = an old GAS that does not send months (monthly).

export const ALL_MONTHS: readonly number[] = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

// "毎月", "6月・12月", or a warning for an unreadable value
export function formatFixedCostMonths(months: readonly number[] | null | undefined): string {
    if (months === null) return '対象の月が読めません(登録されません)';
    if (!Array.isArray(months) || months.length === 0 || months.length >= 12) return '毎月'; // GAS stores all 12 as every month
    return [...months].sort((a, b) => a - b).map(m => `${m}月`).join('・');
}

// Adds or removes one month, keeping the list sorted and duplicate-free
export function toggleFixedCostMonth(months: readonly number[], month: number): number[] {
    const next = months.includes(month) ? months.filter(m => m !== month) : [...months, month];
    return next.sort((a, b) => a - b);
}

// Same name as an existing fixed cost of this source (GAS refuses it with
// Duplicate name, because the fixed-cost id is derived from the name)
export function hasFixedCostName(list: readonly { name: unknown }[], name: string): boolean {
    const wanted = name.trim();
    return list.some(item => String(item.name ?? '').trim() === wanted);
}

// Toast text for an addFixedCost failure (GAS error code in `message`)
export function fixedCostAddErrorMessage(message: string): string {
    if (message === 'Duplicate name') return '同じ名前の定期設定があります。別の名前にしてください(例: NISA取り崩し)';
    if (message === 'Invalid months') return '対象の月が正しくありません';
    if (message === 'Months column in use') return 'シートのF列にほかの値(メモなど)があるため、対象の月を保存できません。F列を空けてください';
    return '追加に失敗しました';
}
