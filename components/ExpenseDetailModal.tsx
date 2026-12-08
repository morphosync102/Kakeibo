import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import { toast } from 'sonner';
import { X, Trash2, Save, AlertCircle, CalendarDays, JapaneseYen } from 'lucide-react';
import { Expense } from '@/lib/api';
import { categoriesForType } from '@/lib/categories';
import { isWriteTimeout, postWrite } from '@/lib/write-queue';
import { isIncome } from '@/lib/expense-analysis';
import { describeFields, otherUnsavedFields, type EditField } from '@/lib/expense-edit';
import type { SourceId } from '@/lib/sources';

interface ExpenseDetailModalProps {
    isOpen: boolean;
    onClose: () => void;
    expense: Expense | null;
    source: SourceId; // required: every write names its kakeibo

    onUpdate: () => void; // Callback to refresh data
    onLocalRemove?: (expense: Expense) => void; // Optimistic removal
    onLocalUpdate?: (expense: Expense, changes: Partial<Expense>) => void; // Optimistic update
    onLocalMerchantUpdate?: (merchant: string, category: string) => void; // Optimistic merchant-wide category
    isDarkMode?: boolean; // the app theme of the screen (not the OS setting)
}

function toDateInputValue(date: string) {
    return date.replace(/\//g, '-').slice(0, 10);
}

export default function ExpenseDetailModal({ isOpen, onClose, expense, source, onUpdate, onLocalRemove, onLocalUpdate, onLocalMerchantUpdate, isDarkMode = false }: ExpenseDetailModalProps) {
    const [selectedCategory, setSelectedCategory] = useState(expense?.category || '');
    const [selectedDate, setSelectedDate] = useState(expense ? toDateInputValue(expense.date) : '');
    const [selectedAmount, setSelectedAmount] = useState(expense ? String(expense.amount) : '');
    const [categoryScope, setCategoryScope] = useState<'single' | 'merchant'>('merchant');
    const [confirmingCategory, setConfirmingCategory] = useState(false);
    const [confirmingDelete, setConfirmingDelete] = useState(false);
    // The field whose save was tapped once while other fields had unsaved edits
    const [confirmingDiscard, setConfirmingDiscard] = useState<EditField | null>(null);
    const dialogRef = useRef<HTMLDivElement>(null);
    const fieldId = useId();
    const closeRef = useRef(onClose);
    useEffect(() => { closeRef.current = onClose; }, [onClose]);

    useEffect(() => {
        if (!isOpen || !expense) return;
        const body = document.body;
        const previousFocus = document.activeElement as HTMLElement | null;
        const scrollY = window.scrollY;
        const previous = { position: body.style.position, top: body.style.top, width: body.style.width, overflow: body.style.overflow };
        body.style.position = 'fixed';
        body.style.top = `-${scrollY}px`;
        body.style.width = '100%';
        body.style.overflow = 'hidden';
        dialogRef.current?.focus();
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') closeRef.current();
            if (event.key !== 'Tab') return;
            const elements = dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]');
            if (!elements?.length) return;
            const first = elements[0];
            const last = elements[elements.length - 1];
            if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) {
                event.preventDefault(); last.focus();
            } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialogRef.current)) {
                event.preventDefault(); first.focus();
            }
        };
        document.addEventListener('keydown', onKeyDown);
        return () => {
            Object.assign(body.style, previous);
            window.scrollTo(0, scrollY);
            previousFocus?.focus({ preventScroll: true });
            document.removeEventListener('keydown', onKeyDown);
        };
    }, [isOpen, expense]);

    // Reset the form whenever the modal opens or shows another expense
    // (adjusting state during render instead of in an effect)
    const [syncedFor, setSyncedFor] = useState({ isOpen, expense });
    if (syncedFor.isOpen !== isOpen || syncedFor.expense !== expense) {
        setSyncedFor({ isOpen, expense });
        if (isOpen && expense) {
            setSelectedCategory(expense.category || '未分類');
            setSelectedDate(toDateInputValue(expense.date));
            setSelectedAmount(String(expense.amount));
            setCategoryScope('merchant');
            setConfirmingCategory(false);
            setConfirmingDelete(false);
            setConfirmingDiscard(null);
        }
    }

    if (!isOpen || !expense) return null;

    const originalCategory = expense.category || '未分類';
    const editState = {
        original: { date: toDateInputValue(expense.date), amount: expense.amount, category: originalCategory },
        date: selectedDate,
        amount: selectedAmount,
        category: selectedCategory,
    };
    // Saving one field closes the modal: other unsaved edits would be lost
    // silently, so the first tap warns and a second tap saves this field only
    // (IMPROVEMENTS 6-4). Editing any input clears the pending confirmation.
    const discardBlocks = (field: EditField) => {
        const others = otherUnsavedFields(editState, field);
        if (others.length === 0 || confirmingDiscard === field) return false;
        setConfirmingDiscard(field);
        toast.warning(`${describeFields(others)}の変更がまだ保存されていません。もう一度タップすると、この項目だけを保存して他の変更は破棄します`);
        return true;
    };
    const onEdit = () => setConfirmingDiscard(null);

    // Every edit is optimistic: apply locally and close right away, then send to
    // GAS in the background through the serial write queue (a follow-up edit of
    // the same row strict-matches on the values this write stores). Always
    // refresh afterwards so the screen converges on the server state (restores
    // the row if the write failed). A timeout is not a definite failure: the
    // write may still land, and the refresh shows whichever state GAS has.
    const sendInBackground = (payload: Record<string, unknown>, failureMessage: string) => {
        postWrite({ source, ...payload })
            .catch((e: unknown) => {
                if (isWriteTimeout(e)) {
                    toast.warning('通信がタイムアウトしました。反映されている可能性があります。一覧で確認してください');
                    return;
                }
                const reason = e instanceof Error ? e.message : '';
                toast.error(reason ? `${failureMessage}: ${reason}` : failureMessage);
            })
            .finally(() => onUpdate());
    };

    const handleUpdateDate = () => {
        if (!selectedDate) {
            toast.error('日付を入力してください');
            return;
        }
        if (discardBlocks('date')) return;

        const newDate = selectedDate.replace(/-/g, '/');
        onLocalUpdate?.(expense, { date: newDate });
        toast.success('日付を更新しました');
        onClose();

        sendInBackground({
            action: 'updateTransactionDate',
            id: expense.id,
            currentDate: expense.date,
            merchant: expense.merchant,
            amount: expense.amount,
            date: newDate,
            rowId: expense.rowId // unique row id when available; GAS still verifies the fields above
        }, '日付の更新に失敗しました');
    };

    const handleUpdateAmount = () => {
        const amount = Number(selectedAmount);
        if (!selectedAmount || !isFinite(amount) || amount <= 0) {
            toast.error('正しい金額を入力してください');
            return;
        }
        if (discardBlocks('amount')) return;

        onLocalUpdate?.(expense, { amount });
        toast.success('金額を更新しました');
        onClose();

        sendInBackground({
            action: 'updateTransaction',
            id: expense.id,
            currentDate: expense.date,
            currentMerchant: expense.merchant,
            currentAmount: expense.amount,
            amount,
            rowId: expense.rowId
        }, '金額の更新に失敗しました');
    };

    const handleUpdateCategory = () => {
        const category = selectedCategory;
        if (category === originalCategory) return; // nothing to save (the button is disabled too)
        if (discardBlocks('category')) return;

        // Single-row change: strict-matched updateTransaction, no extra confirm needed
        if (categoryScope === 'single') {
            onLocalUpdate?.(expense, { category });
            toast.success(`この明細のカテゴリを「${category}」に変更しました`);
            onClose();

            sendInBackground({
                action: 'updateTransaction',
                id: expense.id,
                currentDate: expense.date,
                currentMerchant: expense.merchant,
                currentAmount: expense.amount,
                category,
                rowId: expense.rowId
            }, 'カテゴリの更新に失敗しました');
            return;
        }

        // Merchant-wide change also rewrites the auto-categorize rule: two-tap confirm
        if (!confirmingCategory) {
            setConfirmingCategory(true);
            return;
        }

        // Every row of this merchant on screen, like the sheet (IMPROVEMENTS 6-8)
        if (onLocalMerchantUpdate) onLocalMerchantUpdate(expense.merchant, category);
        else onLocalUpdate?.(expense, { category });
        toast.success(`カテゴリを「${category}」に変更しました`);
        onClose();

        sendInBackground({
            action: 'updateCategory',
            merchant: expense.merchant,
            category
        }, 'カテゴリの更新に失敗しました');
    };

    const handleDelete = () => {
        if (!confirmingDelete) {
            setConfirmingDelete(true);
            return;
        }

        onLocalRemove?.(expense);
        toast.success('削除しました');
        onClose();

        sendInBackground({
            action: 'deleteTransaction',
            id: expense.id,
            // Extra fields for strict row matching (older GAS ignores them)
            date: expense.date,
            merchant: expense.merchant,
            amount: expense.amount,
            rowId: expense.rowId
        }, '削除に失敗しました');
    };

    return createPortal(
        <div className={clsx(isDarkMode && "dark", "fixed inset-0 z-[100] flex items-center justify-center px-4 pt-[calc(1rem+env(safe-area-inset-top))] pb-[calc(1rem+env(safe-area-inset-bottom))] bg-black/50 backdrop-blur-sm animate-in fade-in duration-200")}>
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="expense-detail-title" tabIndex={-1} className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-sm max-h-[calc(100dvh-2rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] overflow-y-auto overscroll-contain shadow-xl outline-none">
                {/* Header */}
                <div className="px-6 py-4 border-b border-gray-100 dark:border-slate-800 flex justify-between items-center">
                    <h3 id="expense-detail-title" className="font-bold text-lg text-gray-900 dark:text-white">明細詳細</h3>
                    <button aria-label="明細詳細を閉じる" onClick={onClose} className="p-2 -mr-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 rounded-full hover:bg-gray-100 dark:hover:bg-slate-800 transition-colors">
                        <X size={20} />
                    </button>
                </div>

                {/* Body */}
                <div className="p-6 space-y-6">
                    {/* Basic Info */}
                    <div className="text-center space-y-2">
                        <div className="text-sm text-gray-500 dark:text-gray-400">{expense.date}</div>
                        <div className="text-xl font-bold text-gray-900 dark:text-white line-clamp-2">{expense.merchant}</div>
                        <div className={clsx("text-3xl font-bold font-mono tracking-tight", isIncome(expense) ? "text-emerald-500" : "text-gray-900 dark:text-white")}>
                            ¥{expense.amount.toLocaleString()}
                        </div>
                    </div>

                    {/* Date Editor */}
                    <div className="space-y-2">
                        <label htmlFor={`${fieldId}-date`} className="text-xs font-semibold text-gray-500 uppercase tracking-wider">日付変更</label>
                        <input
                            id={`${fieldId}-date`}
                            type="date"
                            value={selectedDate}
                            onChange={(e) => { setSelectedDate(e.target.value); onEdit(); }}
                            className="w-full text-base p-3 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 dark:text-white"
                        />
                        <button
                            onClick={handleUpdateDate}
                            disabled={selectedDate === toDateInputValue(expense.date)}
                            className={clsx(
                                "w-full py-3 rounded-xl font-bold text-white flex items-center justify-center gap-2 transition-all active:scale-[0.98]",
                                selectedDate === toDateInputValue(expense.date)
                                    ? "bg-blue-300 dark:bg-blue-900/60"
                                    : "bg-blue-600 hover:bg-blue-700"
                            )}
                        >
                            <CalendarDays size={18} />
                            日付を保存
                        </button>
                        <p className="text-xs text-gray-400">選択した明細1件の日付だけを変更します。</p>
                    </div>

                    {/* Amount Editor */}
                    <div className="space-y-2">
                        <label htmlFor={`${fieldId}-amount`} className="text-xs font-semibold text-gray-500 uppercase tracking-wider">金額変更</label>
                        <div className="relative">
                            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm">¥</span>
                            <input
                                id={`${fieldId}-amount`}
                                type="number"
                                inputMode="numeric"
                                value={selectedAmount}
                                onChange={(e) => { setSelectedAmount(e.target.value); onEdit(); }}
                                className="w-full text-base p-3 pl-8 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 dark:text-white font-bold"
                            />
                        </div>
                        <button
                            onClick={handleUpdateAmount}
                            disabled={selectedAmount === String(expense.amount)}
                            className={clsx(
                                "w-full py-3 rounded-xl font-bold text-white flex items-center justify-center gap-2 transition-all active:scale-[0.98]",
                                selectedAmount === String(expense.amount)
                                    ? "bg-blue-300 dark:bg-blue-900/60"
                                    : "bg-blue-600 hover:bg-blue-700"
                            )}
                        >
                            <JapaneseYen size={18} />
                            金額を保存
                        </button>
                        <p className="text-xs text-gray-400">選択した明細1件の金額だけを変更します。</p>
                    </div>

                    {/* Category Selector */}
                    <div className="space-y-2">
                        <label htmlFor={`${fieldId}-category`} className="text-xs font-semibold text-gray-500 uppercase tracking-wider">カテゴリ変更</label>
                        <div className="relative">
                            <select
                                id={`${fieldId}-category`}
                                value={selectedCategory}
                                onChange={(e) => { setSelectedCategory(e.target.value); setConfirmingCategory(false); onEdit(); }}
                                className="w-full text-base p-3 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-xl appearance-none focus:outline-none focus:ring-2 focus:ring-blue-500 dark:text-white"
                            >
                                {categoriesForType(expense.type).map(cat => (
                                    <option key={cat} value={cat}>{cat}</option>
                                ))}
                            </select>
                        </div>
                        {/* Scope selector */}
                        <div className="flex p-1 rounded-lg bg-gray-100 dark:bg-slate-800">
                            <button
                                onClick={() => { setCategoryScope('merchant'); setConfirmingCategory(false); }}
                                className={clsx(
                                    "flex-1 py-1.5 text-xs font-bold rounded-md transition-all",
                                    categoryScope === 'merchant' ? "bg-white dark:bg-slate-600 text-gray-800 dark:text-white shadow-sm" : "text-gray-400"
                                )}
                            >
                                この店舗すべて
                            </button>
                            <button
                                onClick={() => { setCategoryScope('single'); setConfirmingCategory(false); }}
                                className={clsx(
                                    "flex-1 py-1.5 text-xs font-bold rounded-md transition-all",
                                    categoryScope === 'single' ? "bg-white dark:bg-slate-600 text-gray-800 dark:text-white shadow-sm" : "text-gray-400"
                                )}
                            >
                                この明細のみ
                            </button>
                        </div>
                        <p className="text-xs text-gray-400 flex items-start gap-1">
                            <AlertCircle size={12} className="mt-0.5 shrink-0" />
                            {categoryScope === 'merchant'
                                ? '変更すると、このお店の過去・未来の取引もすべてこのカテゴリに統一されます。'
                                : 'この明細1件だけを変更します。自動分類ルールは変わりません。'}
                        </p>
                    </div>

                    {/* Actions */}
                    <div className="space-y-3 pt-2">
                        <button
                            onClick={handleUpdateCategory}
                            disabled={selectedCategory === originalCategory}
                            className={clsx(
                                "w-full py-3.5 rounded-xl font-bold text-white flex items-center justify-center gap-2 transition-all active:scale-[0.98]",
                                selectedCategory === originalCategory
                                    ? "bg-blue-300 dark:bg-blue-900/60"
                                    : confirmingCategory
                                        ? "bg-amber-500 hover:bg-amber-600 shadow-lg shadow-amber-500/20"
                                        : "bg-blue-600 hover:bg-blue-700 shadow-lg shadow-blue-500/20"
                            )}
                        >
                            <Save size={18} />
                            {confirmingCategory ? 'もう一度タップで店舗全体に適用' : 'カテゴリ設定を保存'}
                        </button>

                        <button
                            onClick={handleDelete}
                            className={clsx(
                                "w-full py-3.5 rounded-xl font-bold flex items-center justify-center gap-2 transition-colors",
                                confirmingDelete
                                    ? "bg-red-600 hover:bg-red-700 text-white"
                                    : "text-red-500 hover:text-red-600 bg-red-50 hover:bg-red-100 dark:bg-red-900/20 dark:hover:bg-red-900/30"
                            )}
                        >
                            <Trash2 size={18} />
                            {confirmingDelete ? 'もう一度タップで削除' : 'この明細を削除'}
                        </button>
                    </div>
                </div>
            </div>
        </div>, document.body
    );
}
