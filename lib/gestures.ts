// Month swipe on the calendar (IMPROVEMENTS 6-9). Client-safe, no imports.

// A horizontal move shorter than this is not a swipe
export const SWIPE_MIN_DISTANCE = 50;
// The horizontal move must exceed the vertical one by this factor, so a
// slightly diagonal vertical scroll never changes the month
export const SWIPE_DIRECTION_RATIO = 1.5;

export interface Point { x: number; y: number }

// +1: next month (finger moved left), -1: previous month, 0: not a swipe
export function swipeMonthDelta(start: Point | null, end: Point | null): -1 | 0 | 1 {
    if (!start || !end) return 0;
    const dx = start.x - end.x;
    const dy = start.y - end.y;
    if (Math.abs(dx) < SWIPE_MIN_DISTANCE) return 0;
    if (Math.abs(dx) <= Math.abs(dy) * SWIPE_DIRECTION_RATIO) return 0;
    return dx > 0 ? 1 : -1;
}
