import { clsx } from 'clsx';

// Backdrop behind the status bar for screens without a sticky header
// (calendar, statistics): content scrolling up passes under it instead of
// under the clock. Same colors as the Dashboard / Manage sticky header.
// z-40: above the page, below the bottom nav (z-50), the detail modal
// (z-[100]) and the toasts. Height 0 where there is no safe area.
export default function SafeAreaTopBand({ isDarkMode }: { isDarkMode: boolean }) {
    return (
        <div
            aria-hidden="true"
            data-safe-area-top-band=""
            className={clsx('fixed top-0 inset-x-0 z-40 h-[env(safe-area-inset-top)] pointer-events-none', isDarkMode ? 'bg-slate-950' : 'bg-white')}
        />
    );
}
