import type { Update } from '../shared/types.js';

/**
 * Merge one Update into the displayed Timeline.
 *
 * Pure: never mutates `display` and touches no DOM or browser globals.
 * - Returns a new array with `incoming` inserted so `seq` stays strictly ascending.
 * - If `incoming.seq` is already present, `incoming` is discarded and the same
 *   `display` array is returned unchanged (same reference), so callers can detect
 *   a no-op with `result === display`.
 *
 * Used for both live SSE events and catch-up batches (Requirements 3.4, 3.6).
 */
export function mergeUpdate(display: readonly Update[], incoming: Update): Update[] {
  // Binary search for the first index whose seq is >= incoming.seq.
  let lo = 0;
  let hi = display.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((display[mid] as Update).seq < incoming.seq) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  const existing = display[lo];
  if (existing !== undefined && existing.seq === incoming.seq) {
    return display as Update[];
  }

  const merged = display.slice();
  merged.splice(lo, 0, incoming);
  return merged;
}
