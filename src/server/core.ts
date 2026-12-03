import type { Update } from '../shared/types.js';
import { AppendQueue } from './append-queue.js';
import type { AcceptedListener } from './append-queue.js';
import { DataFileWriter, loadDataFile } from './data-file-io.js';
import type { WarnLogger } from './data-file-io.js';
import { SseHub } from './sse-hub.js';
import { TimelineStore } from './timeline-store.js';

export interface CoreOptions {
  /** Path of the Data_File to load and append to. */
  dataFilePath: string;
  /** Receives startup warnings (for example an Incomplete_Tail). Defaults to `console.warn`. */
  warn?: WarnLogger;
  /** Time source for the `at` field of new Updates. Defaults to the system clock. */
  now?: () => Date;
}

/** The server's state and write path, built from the Data_File. */
export interface Core {
  /** The in-memory Timeline. After startup its `nextSeq` is N + 1 (Requirement 5.4). */
  readonly store: TimelineStore;
  /** The single-writer queue every action goes through. */
  readonly queue: AppendQueue;
  /** Fans accepted Updates out to open SSE streams. Call `hub.close()` on shutdown. */
  readonly hub: SseHub;
  /**
   * Sets the listener called once for each accepted Update, after the Entry is
   * flushed and the Update is in the Timeline. Replaces any earlier listener.
   * Pass `undefined` to clear it.
   */
  setOnAccepted(listener: AcceptedListener | undefined): void;
}

/**
 * Loads the Data_File and builds the Timeline, the writer and the queue
 * (Requirements 5.3, 5.4).
 *
 * Replaying the loaded Entries into a new `TimelineStore` gives the same
 * Timeline as before the restart and sets `nextSeq` to N + 1. An
 * Incomplete_Tail is dropped and logged by `loadDataFile` (Requirement 5.12).
 * A Malformed_Entry makes `loadDataFile` throw a `StartupError`, which
 * propagates so the caller can refuse to start.
 */
export async function createCore(options: CoreOptions): Promise<Core> {
  const { entries } = await loadDataFile(options.dataFilePath, options.warn);

  const store = new TimelineStore(entries);
  const writer = new DataFileWriter(options.dataFilePath);

  let listener: AcceptedListener | undefined;
  // The queue gets a fixed forwarder so the listener can be set after construction.
  const forward = (update: Update): void => {
    listener?.(update);
  };

  const queue = new AppendQueue({
    writer,
    store,
    onAccepted: forward,
    ...(options.now !== undefined ? { now: options.now } : {}),
  });

  const hub = new SseHub(store);

  const core: Core = {
    store,
    queue,
    hub,
    setOnAccepted(next: AcceptedListener | undefined): void {
      listener = next;
    },
  };
  // The queue calls the listener only after the Entry is flushed and stored,
  // so SSE delivery never precedes durability (Requirements 3.2, 5.1).
  core.setOnAccepted((update) => hub.broadcast(update));
  return core;
}
