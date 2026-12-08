'use client';

import { useExpenses } from '@/hooks/useExpenses';
import { useEffect, useState, useRef, useMemo } from 'react';
import { format } from 'date-fns';
import { RefreshCw, Calendar as CalendarIcon } from 'lucide-react';
import { clsx } from 'clsx';
import { PieChart, Pie, Cell, ResponsiveContainer } from 'recharts';
import { toast } from 'sonner';
import BottomNav from '@/components/BottomNav';
import SourceSwitcher from '@/components/SourceSwitcher';
import ExpenseDetailModal from './ExpenseDetailModal';
import { Expense } from '@/lib/api';
import { EXPENSE_CATEGORIES as CATEGORIES } from '@/lib/categories';
import { expensesInCategory } from '@/lib/expense-analysis';
import { getSource, type SourceId } from '@/lib/sources';
import { ACCENT_CLASSES, pickMode } from '@/lib/theme';

// Lovely color palette for finance categories
const COLORS = ['#6366f1', '#ec4899', '#f59e0b', '#10b981', '#3b82f6', '#8b5cf6', '#ef4444', '#14b8a6'];

interface DashboardProps {
    source: SourceId;
}

export default function Dashboard({ source }: DashboardProps) {
    const sourceInfo = getSource(source);
    const isDarkMode = sourceInfo.theme.dark;
    const accent = ACCENT_CLASSES[sourceInfo.theme.accent];
    const { expenses, loading, error, refresh, removeLocal, updateLocal, updateMerchantLocal } = useExpenses(source);
    const currentMonth = format(new Date(), 'yyyy/MM');
    const [selectedMonth, setSelectedMonth] = useState<string>(currentMonth);
    const [selectedCategoryState, setSelectedCategoryState] = useState<{ month: string; category: string | null }>(() => ({
        month: currentMonth,
        category: null,
    }));
    const [selectedExpense, setSelectedExpense] = useState<Expense | null>(null);
    const [hasInitialScroll, setHasInitialScroll] = useState(false);
    const scrollContainerRef = useRef<HTMLDivElement>(null);

    // Theme-based colors
    const bgColor = pickMode(accent.pageBg, isDarkMode);
    const cardBgColor = pickMode(accent.card, isDarkMode);
    const textColor = isDarkMode ? 'text-gray-100' : 'text-gray-800';
    const subTextColor = isDarkMode ? 'text-gray-400' : 'text-gray-500';
    const headerBg = isDarkMode ? 'bg-slate-950 border-slate-800' : 'bg-white border-b';

    // 1. Group expenses by month
    const monthlyData = useMemo(() => {
        const grouped: Record<string, typeof expenses> = {};
        expenses.forEach(item => {
            const monthKey = item.date.substring(0, 7); // YYYY/MM
            if (!grouped[monthKey]) grouped[monthKey] = [];
            grouped[monthKey].push(item);
        });
        return grouped;
    }, [expenses]);

    // 2. Generate list of months
    const availableMonths = useMemo(() => {
        const keys = Object.keys(monthlyData);
        if (!keys.includes(currentMonth)) keys.push(currentMonth);
        return keys.sort();
    }, [monthlyData, currentMonth]);

    // 3. Current View Data
    const currentViewData = useMemo(() => {
        return monthlyData[selectedMonth] || [];
    }, [monthlyData, selectedMonth]);

    const currentViewTotal = useMemo(() => {
        return currentViewData.filter(d => d.type !== 'Income').reduce((sum, item) => sum + item.amount, 0);
    }, [currentViewData]);

    const categoryChartData = useMemo(() => {
        const catTotals: Record<string, number> = {};
        currentViewData.filter(d => d.type !== 'Income').forEach(item => {
            const cat = item.category || '未分類';
            catTotals[cat] = (catTotals[cat] || 0) + item.amount;
        });

        return Object.entries(catTotals)
            .map(([name, value]) => {
                let colorIndex;
                const knownIndex = CATEGORIES.indexOf(name);
                if (knownIndex >= 0) {
                    colorIndex = knownIndex;
                } else {
                    // Generates a deterministic index for unknown categories based on string hash
                    const hash = name.split('').reduce((acc, char) => acc + char.charCodeAt(0), 0);
                    colorIndex = hash;
                }

                return {
                    name,
                    value,
                    color: COLORS[colorIndex % COLORS.length]
                };
            })
            .sort((a, b) => {
                const indexA = CATEGORIES.indexOf(a.name);
                const indexB = CATEGORIES.indexOf(b.name);
                // If not in list, put at end
                const posA = indexA === -1 ? 999 : indexA;
                const posB = indexB === -1 ? 999 : indexB;
                return posA - posB;
            });
    }, [currentViewData]);

    const selectedCategory = selectedCategoryState.month === selectedMonth ? selectedCategoryState.category : null;
    const updateSelectedCategory = (category: string | null | ((previous: string | null) => string | null)) => {
        setSelectedCategoryState(previous => ({
            month: selectedMonth,
            category: typeof category === 'function' ? category(previous.month === selectedMonth ? previous.category : null) : category,
        }));
    };

    // Filtered List Data
    const filteredViewData = useMemo(() => {
        // A category comes from the expense chart: income rows are not mixed in (6-5)
        const data = selectedCategory ? expensesInCategory(currentViewData, selectedCategory) : [...currentViewData];
        return data.sort((a, b) => b.date.localeCompare(a.date));
    }, [currentViewData, selectedCategory]);

    // Surface fetch failures without wiping the cached list
    useEffect(() => {
        if (error) toast.error(error);
    }, [error]);

    // Center the current month on initial load.
    useEffect(() => {
        if (!loading && availableMonths.length > 0 && !hasInitialScroll && scrollContainerRef.current) {
            setTimeout(() => {
                const container = scrollContainerRef.current;
                if (container) {
                    const currentMonthCard = container.querySelector<HTMLElement>(`[data-month="${currentMonth}"]`);
                    currentMonthCard?.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'center' });
                    setHasInitialScroll(true);
                }
            }, 100);
        }
    }, [loading, availableMonths, currentMonth, hasInitialScroll]);

    // Observe which card is in view
    useEffect(() => {
        const container = scrollContainerRef.current;
        if (!container) return;

        const observer = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    const month = entry.target.getAttribute('data-month');
                    if (month) {
                        setSelectedMonth(month);
                    }
                }
            });
        }, {
            root: container,
            threshold: 0.6
        });

        const cards = container.querySelectorAll('.month-card');
        cards.forEach(card => observer.observe(card));

        return () => observer.disconnect();
    }, [availableMonths]);

    return (
        <main className={clsx("min-h-screen pb-[calc(7rem+env(safe-area-inset-bottom))] transition-colors duration-300", bgColor)}>
            {/* Header */}
            <header className={clsx("px-6 pb-4 sticky top-0 z-10 flex justify-between items-center shadow-sm safe-area-top transition-colors", headerBg)}>
                <h1 className={clsx("text-xl font-bold", textColor)}>
                    {sourceInfo.dashboardTitle}
                </h1>
                <button
                    onClick={refresh}
                    className={clsx("p-2 rounded-full transition-colors", isDarkMode ? "hover:bg-slate-800 active:bg-slate-700" : "hover:bg-gray-100 active:bg-gray-200")}
                    disabled={loading}
                >
                    <RefreshCw size={20} className={clsx("loading-icon", loading && "animate-spin", isDarkMode ? "text-gray-400" : "text-gray-600")} />
                </button>
            </header>
            <SourceSwitcher source={source} />

            {/* Swipeable Dashboard Cards Container */}
            <div className="pt-2 pb-2">
                <div
                    ref={scrollContainerRef}
                    className="flex overflow-x-auto snap-x snap-mandatory p-4 gap-4 scrollbar-hide"
                >
                    {availableMonths.map((month) => {
                        const dataForMonth = monthlyData[month] || [];
                        // const total = dataForMonth.reduce((s, i) => s + i.amount, 0);
                        const isCurrent = month === selectedMonth;
                        const isRealCurrentMonth = month === currentMonth;

                        const income = dataForMonth.filter(d => d.type === 'Income').reduce((s, i) => s + i.amount, 0);
                        const expense = dataForMonth.filter(d => d.type !== 'Income').reduce((s, i) => s + i.amount, 0);
                        const balance = income - expense;

                        return (
                            <div
                                key={month}
                                data-month={month}
                                className="month-card snap-center shrink-0 w-full max-w-[85vw] sm:max-w-sm"
                            >
                                <div className={clsx(
                                    "rounded-2xl p-6 text-white shadow-lg transition-transform duration-300 relative overflow-hidden",
                                    isCurrent ? "scale-100 opacity-100 ring-2 ring-offset-2" : "scale-95 opacity-80",
                                    pickMode(accent.monthCardRing, isCurrent && isDarkMode),
                                    // Card Colors
                                    isRealCurrentMonth
                                        ? pickMode(accent.monthCardCurrent, isDarkMode)
                                        : (isDarkMode ? "bg-gradient-to-br from-slate-700 to-slate-800" : "bg-gradient-to-br from-slate-500 to-slate-700")
                                )}>
                                    <div className="absolute -top-10 -right-10 w-40 h-40 bg-white/10 rounded-full blur-2xl pointer-events-none" />

                                    <div className="flex items-center justify-between mb-4 relative z-10">
                                        <div className="flex items-center gap-2 opacity-90">
                                            <CalendarIcon size={16} />
                                            <span className="text-sm font-medium">
                                                {isRealCurrentMonth ? "今月の収支" : `${month.split('/')[1]}月の収支`}
                                            </span>
                                        </div>
                                        <span className="text-xs bg-white/20 px-2 py-1 rounded-full">{month}</span>
                                    </div>

                                    <span className="text-4xl font-bold tracking-tight">
                                        ¥{balance.toLocaleString()}
                                    </span>

                                    <div className="mt-6 flex justify-between items-center text-xs opacity-90 relative z-10">
                                        <div className="flex flex-col">
                                            <span className="opacity-70 mb-0.5">収入</span>
                                            <span className="font-bold text-base">¥{income.toLocaleString()}</span>
                                        </div>
                                        <div className="w-px h-8 bg-white/20" />
                                        <div className="flex flex-col items-end">
                                            <span className="opacity-70 mb-0.5">支出</span>
                                            <span className="font-bold text-base">¥{expense.toLocaleString()}</span>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        );
                    })}
                </div>

                {/* Pagination Dots */}
                <div className="flex justify-center gap-1 mb-4">
                    {availableMonths.map(m => (
                        <div
                            key={m}
                            className={clsx(
                                "w-1.5 h-1.5 rounded-full transition-colors",
                                m === selectedMonth ? accent.dotActive : (isDarkMode ? "bg-slate-700" : "bg-gray-300")
                            )}
                        />
                    ))}
                </div>
            </div>

            {/* Category Breakdown */}
            <div className="px-4 mb-6">
                <h2 className={clsx("text-sm font-semibold mb-3 px-2 flex justify-between", subTextColor)}>
                    <span>{selectedMonth.split('/')[1]}月のレポート</span>
                    <span className={clsx("text-xs font-normal px-2 py-1 rounded", isDarkMode ? "bg-slate-800 text-gray-300" : "bg-gray-100")}>
                        {selectedMonth}
                    </span>
                </h2>

                {/* Chart */}
                {categoryChartData.length > 0 ? (
                    <div className="h-64 -my-4 relative z-0 outline-none" style={{ outline: 'none' }}>
                        <ResponsiveContainer width="100%" height="100%">
                            <PieChart>
                                <Pie
                                    data={categoryChartData}
                                    cx="50%"
                                    cy="50%"
                                    innerRadius={60}
                                    outerRadius={80}
                                    paddingAngle={5}
                                    dataKey="value"
                                    stroke={isDarkMode ? "#020617" : "#fff"}
                                    startAngle={90}
                                    endAngle={-270}
                                    isAnimationActive={true}
                                >
                                    {categoryChartData.map((entry, index) => (
                                        <Cell key={`cell-${index}`} fill={entry.color} stroke="none" style={{ outline: 'none' }} />
                                    ))}
                                </Pie>
                            </PieChart>
                        </ResponsiveContainer>
                        {/* Center Text (Total) */}
                        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                            <div className="text-center">
                                <div className={clsx("text-xs", isDarkMode ? "text-gray-500" : "text-gray-400")}>Total</div>
                                <div className={clsx("font-bold", isDarkMode ? "text-gray-200" : "text-gray-700")}>¥{currentViewTotal.toLocaleString()}</div>
                            </div>
                        </div>
                    </div>
                ) : (
                    <div className={clsx("h-40 flex items-center justify-center text-gray-400 rounded-xl border border-dashed", isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-gray-200")}>
                        データがありません
                    </div>
                )}

                {/* Legend List */}
                <div className="grid grid-cols-2 gap-3 mt-2">
                    {categoryChartData.map((item, i) => (
                        <button
                            key={i}
                            onClick={() => updateSelectedCategory(prev => prev === item.name ? null : item.name)}
                            className={clsx(
                                "p-3 rounded-xl shadow-sm border flex items-center justify-between transition-all",
                                selectedCategory === item.name
                                    ? pickMode(accent.categorySelected, isDarkMode)
                                    : clsx(cardBgColor, isDarkMode ? "hover:bg-slate-800" : "hover:bg-gray-50"),
                                selectedCategory && selectedCategory !== item.name && "opacity-50"
                            )}
                        >
                            <div className="flex items-center gap-2">
                                <div className="w-3 h-3 rounded-full" style={{ backgroundColor: item.color }} />
                                <div className={clsx("text-xs", isDarkMode ? "text-gray-400" : "text-gray-500")}>{item.name}</div>
                            </div>
                            <div className={clsx("text-sm font-bold", isDarkMode ? "text-gray-200" : "text-gray-800")}>¥{item.value.toLocaleString()}</div>
                        </button>
                    ))}
                </div>
            </div>

            {/* Expense List */}
            <div className="px-4">
                <h2 className={clsx("text-sm font-semibold mb-3 px-2 flex justify-between items-center", subTextColor)}>
                    <span>
                        {selectedCategory
                            ? `${selectedCategory}の履歴 (${filteredViewData.length}件)`
                            : `${selectedMonth.split('/')[1]}月の履歴`}
                    </span>
                    {selectedCategory && (
                        <button
                            onClick={() => updateSelectedCategory(null)}
                            className={clsx("text-xs hover:underline", accent.linkText)}
                        >
                            解除
                        </button>
                    )}
                </h2>

                {loading && expenses.length === 0 ? (
                    <div className="space-y-3">
                        {[...Array(3)].map((_, i) => (
                            <div key={i} className={clsx("h-20 rounded-xl animate-pulse", isDarkMode ? "bg-slate-900" : "bg-white")} />
                        ))}
                    </div>
                ) : (
                    <div className="space-y-3">
                        {filteredViewData.map((item, index) => (
                            <div
                                key={`${item.id}-${index}`}
                                onClick={() => setSelectedExpense(item)}
                                className={clsx(
                                    "p-4 rounded-xl shadow-sm border flex justify-between items-center cursor-pointer transition-transform active:scale-[0.99]",
                                    cardBgColor
                                )}
                            >
                                <div>
                                    <div className="text-xs text-gray-400 mb-0.5">{format(new Date(item.date), 'M/d (EEE)')}</div>
                                    <div className={clsx("font-medium line-clamp-1", isDarkMode ? "text-gray-200" : "text-gray-800")}>{item.merchant}</div>
                                    <span className={clsx(
                                        "inline-block mt-1 text-[10px] px-2 py-0.5 rounded-full",
                                        item.type === 'Income'
                                            ? (isDarkMode ? "bg-emerald-900/30 text-emerald-400" : "bg-emerald-100 text-emerald-600")
                                            : (isDarkMode ? "bg-slate-800 text-slate-400" : "bg-gray-100 text-gray-500")
                                    )}>
                                        {item.category || '未分類'}
                                    </span>
                                </div>
                                <div className="flex items-center gap-3">
                                    <div className={clsx(
                                        "text-lg font-bold",
                                        item.type === 'Income'
                                            ? (isDarkMode ? "text-emerald-400" : "text-emerald-600")
                                            : (isDarkMode ? "text-gray-100" : "text-gray-900")
                                    )}>
                                        {item.type === 'Income' ? '+' : ''}¥{item.amount.toLocaleString()}
                                    </div>
                                </div>
                            </div>
                        ))}

                        {filteredViewData.length === 0 && (
                            <div className="text-center py-10 text-gray-400">
                                {selectedCategory ? 'このカテゴリの履歴はありません' : 'この月のデータはありません'}
                            </div>
                        )}
                    </div>
                )}
            </div>

            <ExpenseDetailModal
                isOpen={!!selectedExpense}
                onClose={() => setSelectedExpense(null)}
                expense={selectedExpense}
                source={source}
                onUpdate={refresh}
                onLocalRemove={removeLocal}
                onLocalUpdate={updateLocal}
                onLocalMerchantUpdate={updateMerchantLocal}
                isDarkMode={isDarkMode}
            />

            <BottomNav />
        </main>
    );
}
