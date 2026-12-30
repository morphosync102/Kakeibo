// sonner places the toasts 24px (16px at <=600px wide, mobileOffset) from the
// viewport edge. With viewportFit "cover" that is under the status bar, so the
// "追加しました" toast was hidden behind the clock (2026-12-30). Only top is set;
// the other sides keep sonner's defaults. Used by app/layout.tsx.
export const TOAST_OFFSET = { top: "calc(24px + env(safe-area-inset-top))" };
export const TOAST_MOBILE_OFFSET = { top: "calc(16px + env(safe-area-inset-top))" };
