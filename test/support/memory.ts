import fc from "fast-check";
import { AppendQueue } from "../../server/append-queue.js";
import type { EntryWriter } from "../../server/data-file-io.js";
import type { ManagerConfig } from "../../server/manager.js";
import { TimelineStore } from "../../server/timeline-store.js";
import type { Update } from "../../shared/types.js";
import { yieldTurns } from "./actions.js";

/** Drives how many event-loop turns each yield point takes. */
export const scheduleArb: fc.Arbitrary<number[]> = fc.array(fc.integer({ min: 0, max: 4 }), {
  minLength: 1,
  maxLength: 60,
});

/** A queue over an in-memory writer, with what the writer saw and what `onAccepted` announced. */
export interface MemoryTarget {
  queue: AppendQueue;
  store: TimelineStore;
  /** Entries the writer received, in write order. */
  written: Update[];
  /** Updates `onAccepted` announced, in call order. */
  notified: Update[];
  /** The most writes that were in progress at once. */
  maxInFlight(): number;
}

/**
 * Builds an `AppendQueue` whose writer pauses for a number of event-loop turns taken from
 * `schedule` before and after it records each Entry. `hook` runs inside `onAccepted`, after the
 * store holds the Update.
 */
export function memoryTarget(
  manager: ManagerConfig | null,
  schedule: readonly number[] = [0],
  hook?: (update: Update, store: TimelineStore) => void,
): MemoryTarget {
  let cursor = 0;
  const nextDelay = (): number => schedule[cursor++ % Math.max(1, schedule.length)] ?? 0;
  const written: Update[] = [];
  const notified: Update[] = [];
  let inFlight = 0;
  let peak = 0;
  const writer: EntryWriter = {
    async append(update) {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await yieldTurns(nextDelay());
      written.push(update);
      await yieldTurns(nextDelay());
      inFlight -= 1;
    },
  };
  const store = new TimelineStore();
  const queue = new AppendQueue({
    writer,
    store,
    manager,
    now: () => new Date("2025-01-31T12:00:00.000Z"),
    onAccepted: (update) => {
      notified.push(update);
      hook?.(update, store);
    },
  });
  return { queue, store, written, notified, maxInFlight: () => peak };
}
