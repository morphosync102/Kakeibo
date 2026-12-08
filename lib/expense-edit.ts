// The detail modal's unsaved fields (IMPROVEMENTS 6-4). Client-safe, no imports.

export type EditField = 'date' | 'amount' | 'category';

export const EDIT_FIELD_LABELS: Record<EditField, string> = { date: '日付', amount: '金額', category: 'カテゴリ' };

export interface EditState {
    original: { date: string; amount: number; category: string }; // date as yyyy-MM-dd
    date: string;
    amount: string;
    category: string;
}

// Fields whose input differs from the saved value
export function changedFields(state: EditState): EditField[] {
    const fields: EditField[] = [];
    if (state.date !== state.original.date) fields.push('date');
    if (state.amount !== String(state.original.amount)) fields.push('amount');
    if (state.category !== (state.original.category || '未分類')) fields.push('category');
    return fields;
}

// The other unsaved fields that saving `field` alone would discard
export function otherUnsavedFields(state: EditState, field: EditField): EditField[] {
    return changedFields(state).filter(other => other !== field);
}

export function describeFields(fields: EditField[]): string {
    return fields.map(field => EDIT_FIELD_LABELS[field]).join('・');
}
