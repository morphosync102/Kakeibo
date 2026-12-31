'use client';

import Link from 'next/link';
import BottomNav from '@/components/BottomNav';
import SourceSwitcher from '@/components/SourceSwitcher';
import { logout } from '@/lib/client-session';
import { useCallback, useEffect, useRef, useState, useId } from 'react';
import { clsx } from 'clsx';
import { PlusCircle, RefreshCw, Check } from 'lucide-react';
import { format } from 'date-fns';
import { toast } from 'sonner';
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES } from '@/lib/categories';
import { isWriteTimeout, postWrite } from '@/lib/write-queue';
import { getSource, type SourceId } from '@/lib/sources';
import { ACCENT_CLASSES, pickMode, type AccentClasses } from '@/lib/theme';
import { ALL_MONTHS, fixedCostAddErrorMessage, formatFixedCostMonths, hasFixedCostName, toggleFixedCostMonth } from '@/lib/fixed-cost-months';

interface ManageViewProps {
    source: SourceId;
}

type TransactionType = 'Expense' | 'Income';
type Categories = Record<TransactionType, string[]>;

// The manual entry form is "empty" when nothing new has been typed into the
// merchant/amount inputs since the last submit (type/date/category persist).
function isEntryEmpty(form: { merchant: string; amount: string }) {
    return form.merchant === '' && form.amount === '';
}

interface FixedCost {
    id: number;
    type: TransactionType;
    name: string;
    amount: number;
    day: number;
    category: string;
    // [] = every month, null = unreadable sheet value, absent = old GAS (monthly)
    months?: number[] | null;
}

export default function ManageView({ source }: ManageViewProps) {
    const sourceInfo = getSource(source);
    const isDarkMode = sourceInfo.theme.dark;
    const accent = ACCENT_CLASSES[sourceInfo.theme.accent];

    const [activeTab, setActiveTab] = useState<'entry' | 'fixed'>('entry');
    const [formData, setFormData] = useState({
        type: 'Expense',
        date: format(new Date(), 'yyyy-MM-dd'),
        merchant: '',
        amount: '',
        category: '食費'
    });

    const categories: Categories = {
        Expense: EXPENSE_CATEGORIES,
        Income: INCOME_CATEGORIES
    };

    // Latest form value and mount state, read when a background write fails
    const formRef = useRef(formData);
    const mountedRef = useRef(false);
    useEffect(() => { formRef.current = formData; }, [formData]);
    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    // Optimistic: clear the form right away so the next entry can start and
    // send in the background through the serial write queue. On failure the
    // submitted values come back only if the inputs are still empty; a newer
    // input (or an unmounted view) gets a toast naming the failed entry instead.
    // A timeout may still have been applied, so it never restores (a resend
    // would duplicate the row): the user is asked to check the list.
    const handleSubmit = () => {
        const amount = Number(formData.amount);
        if (!formData.amount || !isFinite(amount) || amount <= 0) {
            toast.error('正しい金額を入力してください');
            return;
        }

        const submitted = formData;
        const merchant = submitted.merchant || (submitted.type === 'Income' ? '手動入力(収入)' : '手動入力(支出)');
        setFormData(prev => ({ ...prev, merchant: '', amount: '' }));
        toast.success('追加しました');

        postWrite({
            action: 'addTransaction',
            date: submitted.date.replace(/-/g, '/'), // Match YYYY/MM/DD format
            merchant,
            amount,
            category: submitted.category,
            type: submitted.type,
            source: source // Pass source context
        }).catch(e => {
            console.error(e);
            const describe = `${merchant} ¥${amount.toLocaleString()}`;
            if (isWriteTimeout(e)) {
                toast.warning(`通信がタイムアウトしました(${describe})。反映されている可能性があります。一覧で確認してください`);
                return;
            }
            if (mountedRef.current && isEntryEmpty(formRef.current)) {
                setFormData(submitted);
                toast.error('追加に失敗しました。入力内容を戻しました');
                return;
            }
            toast.error(`追加に失敗しました: ${describe}`);
        });
    };

    const bgColor = pickMode(accent.pageBg, isDarkMode);
    const cardBg = pickMode(accent.card, isDarkMode);
    const textColor = isDarkMode ? 'text-gray-100' : 'text-gray-800';
    const headerBg = isDarkMode ? 'bg-slate-950 border-slate-800' : 'bg-white border-b';

    return (
        <main className={clsx("min-h-screen pb-[calc(7rem+env(safe-area-inset-bottom))] transition-colors", bgColor)} >
            {/* Header */}
            < header className={clsx("px-6 pb-4 sticky top-0 z-10 shadow-sm safe-area-top flex justify-between items-center", headerBg)} >
                <h1 className={clsx("text-xl font-bold", textColor)}>
                    {sourceInfo.manageTitle}
                </h1>
            </header >
            <SourceSwitcher source={source} />

            {/* Tabs */}
            < div className="px-4 py-4" >
                <div className={clsx("flex p-1 rounded-xl border shadow-sm", isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-gray-200")}>
                    <button
                        onClick={() => setActiveTab('entry')}
                        className={clsx(
                            "flex-1 py-2 text-sm font-medium rounded-lg transition-colors",
                            activeTab === 'entry'
                                ? accent.tabActive
                                : (isDarkMode ? "text-gray-400 hover:bg-slate-800" : "text-gray-500 hover:bg-gray-50")
                        )}
                    >
                        手動入力
                    </button>
                    <button
                        onClick={() => setActiveTab('fixed')}
                        className={clsx(
                            "flex-1 py-2 text-sm font-medium rounded-lg transition-colors",
                            activeTab === 'fixed'
                                ? accent.tabActive
                                : (isDarkMode ? "text-gray-400 hover:bg-slate-800" : "text-gray-500 hover:bg-gray-50")
                        )}
                    >
                        固定費設定
                    </button>
                </div>
            </div >

            {/* Content Area */}
            < div className="px-4 space-y-6" >

                {activeTab === 'entry' && (
                    <div className="space-y-6">
                        {/* Manual Entry Section */}
                        <section className={clsx("p-5 rounded-2xl shadow-sm border", cardBg)}>
                            <div className={clsx("flex items-center gap-2 mb-5 font-bold border-b pb-3", textColor, isDarkMode ? "border-slate-800" : "border-gray-100")}>
                                <PlusCircle size={20} className={accent.icon} />
                                <h2>{formData.type === 'Income' ? '収入の入力' : '支出の入力'}</h2>
                            </div>

                            <div className="space-y-4">
                                {/* Type Toggle */}
                                <div className={clsx("flex p-1 rounded-lg", isDarkMode ? "bg-slate-800" : "bg-gray-100")}>
                                    <button
                                        onClick={() => setFormData({ ...formData, type: 'Expense', category: '食費' })}
                                        className={clsx("flex-1 py-2 text-xs font-bold rounded-md transition-all", formData.type === 'Expense' ? "bg-white text-gray-800 shadow-sm" : "text-gray-400")}
                                    >
                                        支出 (Expense)
                                    </button>
                                    <button
                                        onClick={() => setFormData({ ...formData, type: 'Income', category: '給料' })}
                                        className={clsx("flex-1 py-2 text-xs font-bold rounded-md transition-all", formData.type === 'Income' ? "bg-emerald-500 text-white shadow-sm" : "text-gray-400")}
                                    >
                                        収入 (Income)
                                    </button>
                                </div>

                                <div className="flex gap-2">
                                    <input
                                        type="date"
                                        aria-label="日付"
                                        value={formData.date}
                                        onChange={(e) => setFormData({ ...formData, date: e.target.value })}
                                        className={clsx("border rounded-lg p-3 text-sm flex-1 outline-none focus:ring-2", accent.focusRing,
                                            isDarkMode ? "bg-slate-800 border-slate-700 text-white" : "bg-gray-50 border-gray-200"
                                        )}
                                    />
                                    <select
                                        aria-label="カテゴリ"
                                        value={formData.category}
                                        onChange={(e) => setFormData({ ...formData, category: e.target.value })}
                                        className={clsx("flex-1 border rounded-lg p-3 text-sm outline-none focus:ring-2", accent.focusRing,
                                            isDarkMode ? "bg-slate-800 border-slate-700 text-white" : "bg-gray-50 border-gray-200"
                                        )}
                                    >
                                        {(formData.type === 'Income' ? categories.Income : categories.Expense).map(c => (
                                            <option key={c} value={c}>{c}</option>
                                        ))}
                                    </select>
                                </div>

                                <input
                                    type="text"
                                    aria-label="内容"
                                    placeholder="内容 (任意)"
                                    value={formData.merchant}
                                    onChange={(e) => setFormData({ ...formData, merchant: e.target.value })}
                                    className={clsx("w-full border rounded-lg p-3 text-sm outline-none focus:ring-2", accent.focusRing,
                                        isDarkMode ? "bg-slate-800 border-slate-700 text-white placeholder-gray-500" : "bg-gray-50 border-gray-200"
                                    )}
                                />

                                <div className="relative">
                                    <span className="absolute left-3 top-3 text-gray-400 text-sm">¥</span>
                                    <input
                                        type="number"
                                        aria-label="金額"
                                        placeholder="金額"
                                        value={formData.amount}
                                        onChange={(e) => setFormData({ ...formData, amount: e.target.value })}
                                        className={clsx("w-full border rounded-lg p-3 pl-8 text-sm outline-none focus:ring-2 font-bold", accent.focusRing,
                                            isDarkMode ? "bg-slate-800 border-slate-700 text-white placeholder-gray-500" : "bg-gray-50 border-gray-200"
                                        )}
                                        inputMode="numeric"
                                    />
                                </div>

                                <button
                                    onClick={handleSubmit}
                                    className={clsx(
                                        "w-full font-bold py-3.5 rounded-xl shadow-md transition-all flex justify-center items-center gap-2 active:scale-[0.98]",
                                        formData.type === 'Income' ? "bg-emerald-500 hover:bg-emerald-600 text-white" : accent.primaryButton
                                    )}
                                >
                                    <Check size={18} />
                                    <span>追加する</span>
                                </button>
                            </div>
                        </section>

                        {/* Uncategorized Review Section (Optimized for space) */}
                        <section className="opacity-60 pointer-events-none grayscale">
                            <div className="text-center text-xs text-gray-400 mt-8">
                                カテゴリ未設定の自動検出は準備中です...
                            </div>
                        </section>
                    </div>
                )
                }

                {
                    activeTab === 'fixed' && (
                        <FixedCostSection categories={categories} source={source} isDarkMode={isDarkMode} accent={accent} />
                    )
                }

            </div >
            {/* Logout of this device: deletes the cookie and every kakeibo_ cache */}
            <div className="px-4 pb-6 flex justify-center gap-6">
                <Link
                    href="/settings/passkeys"
                    className={clsx("text-sm underline", isDarkMode ? "text-gray-400" : "text-gray-500")}
                >
                    パスキー
                </Link>
                {/* LINE linking: only kakeibo whose LINE destination the user sets (yuki) */}
                {sourceInfo.lineOptional && (
                    <Link
                        href="/settings/line"
                        className={clsx("text-sm underline", isDarkMode ? "text-gray-400" : "text-gray-500")}
                    >
                        LINE 連携
                    </Link>
                )}
                <button
                    type="button"
                    onClick={() => { void logout(); }}
                    className={clsx("text-sm underline", isDarkMode ? "text-gray-400" : "text-gray-500")}
                >
                    ログアウト
                </button>
            </div>
            <BottomNav />
        </main >
    );
}

function FixedCostSection({ categories, source, isDarkMode, accent }: { categories: Categories, source: SourceId, isDarkMode: boolean, accent: Readonly<AccentClasses> }) {
    const [fixedCosts, setFixedCosts] = useState<FixedCost[]>([]);
    const [isLoading, setIsLoading] = useState(false);
    const [isAdding, setIsAdding] = useState(false);
    const [showForm, setShowForm] = useState(false);
    const fieldId = useId();
    const [confirmingDeleteId, setConfirmingDeleteId] = useState<number | null>(null);

    // New Item Form State
    const [newItem, setNewItem] = useState({
        type: 'Expense',
        name: '',
        amount: '',
        day: '27',
        category: '固定費',
        months: [] as number[] // [] = every month
    });

    const days = Array.from({ length: 31 }, (_, i) => i + 1);

    // Initial fetch is served from the Next.js 'fixedCosts' tag cache (which
    // POST writes revalidate). Refetches after a write and the manual refresh
    // pass fresh=true to bypass it, so a list cached by a read that raced the
    // write is never shown.
    const fetchFixedCosts = useCallback(async (fresh = false) => {
        setIsLoading(true);
        try {
            const params = new URLSearchParams({ action: 'getFixedCosts' });
            params.set('source', source);
            if (fresh) params.set('fresh', '1');
            const url = `/api/expenses?${params.toString()}`;
            const res = await fetch(url);
            if (!res.ok) throw new Error('Fetch failed');
            const data = await res.json();
            setFixedCosts(Array.isArray(data) ? data : []);
        } catch (e) {
            console.error(e);
            toast.error('固定費の取得に失敗しました');
        } finally {
            setIsLoading(false);
        }
    }, [source]);

    // Load data when component mounts
    useEffect(() => {
        fetchFixedCosts();
    }, [fetchFixedCosts]);

    const handleAdd = async () => {
        if (!newItem.name.trim() || !newItem.amount) {
            toast.error('名前と金額を入力してください');
            return;
        }
        const amount = Number(newItem.amount);
        if (!isFinite(amount) || amount <= 0) {
            toast.error('正しい金額を入力してください'); // GAS refuses it too (Invalid amount)
            return;
        }
        // The fixed-cost id is derived from the name, so GAS refuses a second
        // one with the same name (Duplicate name); say so before sending
        if (hasFixedCostName(fixedCosts, newItem.name)) {
            toast.error(fixedCostAddErrorMessage('Duplicate name'));
            return;
        }
        setIsAdding(true);
        try {
            await postWrite({
                action: 'addFixedCost',
                source, // Pass source
                type: newItem.type,
                name: newItem.name,
                amount: newItem.amount,
                day: newItem.day,
                category: newItem.category,
                months: newItem.months
            });
            setShowForm(false);
            setNewItem({ ...newItem, name: '', amount: '', months: [] });
            toast.success('定期設定を追加しました');
            fetchFixedCosts(true); // Refresh list
        } catch (e) {
            if (isWriteTimeout(e)) {
                // May have been added: close the form so it is not resent, and show the list
                setShowForm(false);
                setNewItem({ ...newItem, name: '', amount: '', months: [] });
                toast.warning('通信がタイムアウトしました。反映されている可能性があります。一覧で確認してください');
                fetchFixedCosts(true);
            } else {
                toast.error(fixedCostAddErrorMessage(e instanceof Error ? e.message : ''));
            }
        } finally {
            setIsAdding(false);
        }
    };

    // Two-tap confirm, then optimistic removal reconciled in the background
    const handleDelete = (item: FixedCost) => {
        if (confirmingDeleteId !== item.id) {
            setConfirmingDeleteId(item.id);
            return;
        }
        setConfirmingDeleteId(null);
        const previous = fixedCosts;
        setFixedCosts(previous.filter(f => f.id !== item.id));
        toast.success('削除しました');

        // Identifying fields let GAS match the row even if the list is stale
        // (rows shifted by another delete or a manual sheet edit)
        postWrite({
            action: 'deleteFixedCost',
            id: item.id,
            type: item.type,
            name: item.name,
            amount: item.amount,
            day: item.day,
            category: item.category,
            // Matched by GAS only when sent; an unreadable value (null) is left out
            months: Array.isArray(item.months) ? item.months : undefined,
            source // Pass source
        })
            .catch(e => {
                if (isWriteTimeout(e)) {
                    toast.warning('通信がタイムアウトしました。反映されている可能性があります。一覧で確認してください');
                    return; // the fresh refetch below shows whether it was deleted
                }
                toast.error('削除に失敗しました');
                setFixedCosts(previous);
            })
            .finally(() => fetchFixedCosts(true));
    };

    const cardBg = pickMode(accent.card, isDarkMode);
    const textColor = isDarkMode ? "text-gray-200" : "text-gray-800";

    return (
        <div className="space-y-6">
            <div className="bg-blue-50 p-4 rounded-xl text-blue-800 text-xs leading-relaxed">
                ここに登録した項目は、毎月(または選んだ月だけ)指定した日に<strong>自動で家計簿に追加</strong>されます。<br />
                <span className="opacity-70">※家賃やサブスク、毎月の給料、半年ごとの積立の取り崩しなどに便利です。</span>
            </div>

            {/* List */}
            <div className={clsx("p-4 rounded-2xl shadow-sm border min-h-[100px]", cardBg)}>
                <div className="flex justify-between items-center mb-4">
                    <h3 className={clsx("font-bold", textColor)}>登録済みの定期設定</h3>
                    <button aria-label="固定費を再取得" onClick={() => fetchFixedCosts(true)} className={clsx("p-1 rounded-full", isDarkMode ? "hover:bg-slate-800 text-gray-400" : "hover:bg-gray-50 text-gray-400")}>
                        <RefreshCw size={14} className={isLoading ? "animate-spin" : ""} />
                    </button>
                </div>

                <div className="space-y-3">
                    {isLoading && fixedCosts.length === 0 && (
                        [...Array(2)].map((_, i) => (
                            <div key={i} className={clsx("h-12 rounded-xl animate-pulse", isDarkMode ? "bg-slate-800" : "bg-gray-100")} />
                        ))
                    )}

                    {fixedCosts.length === 0 && !isLoading && (
                        <div className="text-center text-gray-400 text-xs py-4">まだ設定がありません</div>
                    )}

                    {fixedCosts.map((item, index) => (
                        <div key={`${item.id}-${index}`} className={clsx("flex justify-between items-center py-3 border-b last:border-0 group", isDarkMode ? "border-slate-800" : "border-gray-50")}>
                            <div className="flex items-center gap-3">
                                <div className={clsx("w-1 h-8 rounded-full", item.type === 'Income' ? "bg-emerald-400" : accent.expenseBar)}></div>
                                <div>
                                    <div className={clsx("font-bold text-sm", textColor)}>{item.name}</div>
                                    <div className={clsx("text-xs", item.months === null ? "text-red-500" : "text-gray-400")}>{formatFixedCostMonths(item.months)} {item.day}日 / {item.category}</div>
                                </div>
                            </div>
                            <div className="flex items-center gap-3">
                                <div className="text-right">
                                    <div className={clsx("font-bold text-sm", item.type === 'Income' ? "text-emerald-600" : (isDarkMode ? "text-gray-200" : "text-gray-800"))}>
                                        ¥{Number(item.amount).toLocaleString()}
                                    </div>
                                    <div className="text-[10px] text-gray-400">{item.type === 'Income' ? '収入' : '支出'}</div>
                                </div>
                                <button
                                    onClick={() => handleDelete(item)}
                                    className={clsx(
                                        "px-2 text-xs whitespace-nowrap transition-colors",
                                        confirmingDeleteId === item.id
                                            ? "text-red-500 font-bold"
                                            : "text-gray-300 hover:text-red-400"
                                    )}
                                >
                                    {confirmingDeleteId === item.id ? '削除する?' : '×'}
                                </button>
                            </div>
                        </div>
                    ))}
                </div>

                {/* Add Button */}
                {!showForm && (
                    <button
                        onClick={() => setShowForm(true)}
                        className={clsx(
                            "mt-6 w-full py-3 border-2 border-dashed rounded-xl text-sm font-bold transition-colors flex justify-center items-center gap-2",
                            isDarkMode
                                ? "border-slate-700 text-gray-500 hover:bg-slate-800"
                                : "border-gray-200 text-gray-400 hover:bg-gray-50",
                            pickMode(accent.addButtonHover, isDarkMode)
                        )}
                    >
                        <PlusCircle size={16} /> 新しい定期設定を追加
                    </button>
                )}
            </div>

            {/* Add Form Modal/Inline */}
            {showForm && (
                <div className={clsx("p-5 rounded-2xl shadow-lg border animate-in fade-in slide-in-from-bottom-2", isDarkMode ? "bg-slate-900" : "bg-white", pickMode(accent.panelBorder, isDarkMode))}>
                    <h3 className={clsx("font-bold mb-4 text-sm", textColor)}>定期設定の追加</h3>

                    <div className="space-y-4">
                        <div className={clsx("flex p-1 rounded-lg", isDarkMode ? "bg-slate-800" : "bg-gray-100")}>
                            <button
                                onClick={() => setNewItem({ ...newItem, type: 'Expense', category: '固定費' })}
                                className={clsx("flex-1 py-1.5 text-xs font-bold rounded-md transition-all", newItem.type === 'Expense' ? "bg-white text-gray-800 shadow-sm" : "text-gray-400")}
                            >
                                支出
                            </button>
                            <button
                                onClick={() => setNewItem({ ...newItem, type: 'Income', category: '給料' })}
                                className={clsx("flex-1 py-1.5 text-xs font-bold rounded-md transition-all", newItem.type === 'Income' ? "bg-emerald-500 text-white shadow-sm" : "text-gray-400")}
                            >
                                収入
                            </button>
                        </div>

                        <div className="flex gap-2">
                            <div className="flex-1">
                                <label htmlFor={`${fieldId}-day`} className="text-[10px] text-gray-400 ml-1">日付</label>
                                <select
                                    id={`${fieldId}-day`}
                                    value={newItem.day}
                                    onChange={(e) => setNewItem({ ...newItem, day: e.target.value })}
                                    className={clsx("w-full border rounded-lg p-2 text-sm outline-none", isDarkMode ? "bg-slate-800 border-slate-700 text-white" : "bg-gray-50 border-gray-200")}
                                >
                                    {days.map(d => <option key={d} value={d}>{d}日</option>)}
                                </select>
                            </div>
                            <div className="flex-[2]">
                                <label htmlFor={`${fieldId}-category`} className="text-[10px] text-gray-400 ml-1">カテゴリ</label>
                                <select
                                    id={`${fieldId}-category`}
                                    value={newItem.category}
                                    onChange={(e) => setNewItem({ ...newItem, category: e.target.value })}
                                    className={clsx("w-full border rounded-lg p-2 text-sm outline-none", isDarkMode ? "bg-slate-800 border-slate-700 text-white" : "bg-gray-50 border-gray-200")}
                                >
                                    {(newItem.type === 'Income' ? categories.Income : categories.Expense).map((c) => (
                                        <option key={c} value={c}>{c}</option>
                                    ))}
                                </select>
                            </div>
                        </div>

                        <fieldset>
                            <legend className="text-[10px] text-gray-400 ml-1">対象の月(選ばなければ毎月)</legend>
                            <div className="grid grid-cols-6 gap-1.5 mt-1">
                                {ALL_MONTHS.map(m => (
                                    <button
                                        key={m}
                                        type="button"
                                        aria-pressed={newItem.months.includes(m)}
                                        aria-label={`${m}月`}
                                        onClick={() => setNewItem({ ...newItem, months: toggleFixedCostMonth(newItem.months, m) })}
                                        className={clsx(
                                            "min-h-11 rounded-lg border text-sm font-bold transition-colors",
                                            newItem.months.includes(m)
                                                ? clsx("text-white border-transparent", accent.solidButton)
                                                : (isDarkMode ? "bg-slate-800 border-slate-700 text-gray-300" : "bg-gray-50 border-gray-200 text-gray-600")
                                        )}
                                    >
                                        {m}月
                                    </button>
                                ))}
                            </div>
                            <div className="flex justify-between items-center mt-1.5 text-xs text-gray-400">
                                <span>{formatFixedCostMonths(newItem.months)}</span>
                                {newItem.months.length > 0 && (
                                    <button type="button" onClick={() => setNewItem({ ...newItem, months: [] })} className="min-h-11 px-2 font-bold">
                                        毎月に戻す
                                    </button>
                                )}
                            </div>
                            {newItem.months.length > 0 && Number(newItem.day) > 28 && (
                                <p className="mt-1 text-xs text-amber-600">
                                    月を選んだ定期設定は、自動登録が失敗すると次の対象月まで入りません。29日以降(月末)は取り戻せないことがあるため、1〜28日がおすすめです。
                                </p>
                            )}
                        </fieldset>

                        <input
                            type="text"
                            aria-label="名前"
                            placeholder="名前 (例: 家賃)"
                            value={newItem.name}
                            onChange={(e) => setNewItem({ ...newItem, name: e.target.value })}
                            className={clsx("w-full border rounded-lg p-3 text-sm outline-none",
                                isDarkMode ? "bg-slate-800 border-slate-700 text-white placeholder-gray-500" : "bg-gray-50 border-gray-200"
                            )}
                        />

                        <input
                            type="number"
                            aria-label="金額"
                            placeholder="金額"
                            value={newItem.amount}
                            onChange={(e) => setNewItem({ ...newItem, amount: e.target.value })}
                            className={clsx("w-full border rounded-lg p-3 text-sm outline-none font-bold",
                                isDarkMode ? "bg-slate-800 border-slate-700 text-white placeholder-gray-500" : "bg-gray-50 border-gray-200"
                            )}
                            inputMode="numeric"
                        />

                        <div className="flex gap-2 pt-2">
                            <button
                                onClick={() => setShowForm(false)}
                                className="flex-1 py-3 text-gray-400 font-bold text-xs"
                            >
                                キャンセル
                            </button>
                            <button
                                onClick={handleAdd}
                                disabled={isAdding}
                                className={clsx("flex-[2] text-white font-bold py-3 rounded-xl shadow-md text-sm", accent.solidButton)}
                            >
                                {isAdding ? '保存中...' : '設定を保存'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

        </div>
    );
}
