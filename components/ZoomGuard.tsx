'use client';

import { useEffect } from 'react';

// Blocks pinch zoom on iOS Safari / home-screen apps (2026-12-19, user request).
// iOS ignores `user-scalable=no` for pinch, so stop its gesture events and
// two-finger touchmoves. One-finger scrolling and swipes are left alone.
export default function ZoomGuard() {
    useEffect(() => {
        const stop = (e: Event) => e.preventDefault();
        const stopMultiTouch = (e: TouchEvent) => {
            if (e.touches.length > 1) e.preventDefault();
        };
        const opts: AddEventListenerOptions = { passive: false };
        document.addEventListener('gesturestart', stop, opts);
        document.addEventListener('gesturechange', stop, opts);
        document.addEventListener('gestureend', stop, opts);
        document.addEventListener('touchmove', stopMultiTouch, opts);
        return () => {
            document.removeEventListener('gesturestart', stop);
            document.removeEventListener('gesturechange', stop);
            document.removeEventListener('gestureend', stop);
            document.removeEventListener('touchmove', stopMultiTouch);
        };
    }, []);

    return null;
}
