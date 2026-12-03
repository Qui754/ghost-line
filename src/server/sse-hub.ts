import type { ServerResponse } from 'node:http';
import type { Update } from '../shared/types.js';
import type { TimelineStore } from './timeline-store.js';

/** Milliseconds a browser's EventSource waits before reconnecting (Requirement 4.8). */
export const RETRY_MS = 3000;

/** Default idle time before a `:keep-alive` comment is sent (Requirement 3.5). */
export const KEEP_ALIVE_MS = 15000;

export interface SseHubOptions {
  /** Idle time in milliseconds before a keep-alive comment is written. Default 15000. */
  keepAliveMs?: number;
}

/** Per-stream bookkeeping needed to clean the stream up. */
interface StreamState {
  /** Time of the last write to the stream, from `Date.now()`. */
  lastWrite: number;
  timer: NodeJS.Timeout | undefined;
  onClose: () => void;
  onError: () => void;
}

/**
 * Fans the Timeline out to open SSE streams.
 *
 * Each event is written as `id: <seq>` and `data: <json>`. The `id` makes a
 * browser's EventSource resend the last seen Sequence_Number as `Last-Event-ID`
 * when it reconnects on its own.
 */
export class SseHub {
  /** Open streams. Registered by `addStream`, removed by `removeStream`. */
  private readonly streams = new Map<ServerResponse, StreamState>();
  private readonly keepAliveMs: number;

  constructor(
    private readonly store: TimelineStore,
    options: SseHubOptions = {},
  ) {
    this.keepAliveMs = options.keepAliveMs ?? KEEP_ALIVE_MS;
  }

  /** Number of streams currently registered. */
  get streamCount(): number {
    return this.streams.size;
  }

  /**
   * Opens an SSE stream on `res`: writes the headers and `retry: 3000`, then
   * every Update with `seq` greater than `sinceSeq` in ascending order, and
   * registers the stream for live delivery.
   *
   * The catch-up read and the registration happen in one synchronous step.
   * Node runs no other JavaScript between them, so an Update appended to the
   * store is either in the catch-up batch or delivered by a later broadcast,
   * never both and never neither (Requirements 4.1, 4.4).
   *
   * If `sinceSeq` is greater than the highest `seq` in the Timeline, no
   * catch-up data is sent. A `reset` event tells the client to discard its
   * Timeline and request Catch_Up from 0 (Requirement 4.5).
   */
  addStream(res: ServerResponse, sinceSeq: number): void {
    const since = Number.isFinite(sinceSeq) && sinceSeq > 0 ? Math.floor(sinceSeq) : 0;

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      // Stops nginx-style proxies on free hosts from buffering the stream.
      'X-Accel-Buffering': 'no',
    });
    res.write(`retry: ${RETRY_MS}\n\n`);

    // Read the Timeline and register without yielding.
    const highest = this.store.nextSeq - 1;
    if (since > highest) {
      // `id: 0` makes a native reconnect send Last-Event-ID 0, a full Catch_Up.
      res.write('id: 0\nevent: reset\ndata: {}\n\n');
    } else {
      for (const update of this.store.since(since)) {
        this.writeUpdate(res, update);
      }
    }

    const state: StreamState = {
      lastWrite: Date.now(),
      timer: undefined,
      onClose: () => this.removeStream(res),
      onError: () => this.removeStream(res),
    };
    res.on('close', state.onClose);
    res.on('error', state.onError);
    this.streams.set(res, state);
    this.scheduleKeepAlive(res, state, this.keepAliveMs);
  }

  /**
   * Writes `update` to every open stream. A stream whose write throws is
   * removed and destroyed; the other streams still receive the Update
   * (Requirement 3.2).
   */
  broadcast(update: Update): void {
    // Copy the keys: removeStream mutates the map while we iterate.
    for (const res of [...this.streams.keys()]) {
      const state = this.streams.get(res);
      if (state === undefined) continue;
      try {
        this.writeUpdate(res, update);
        state.lastWrite = Date.now();
      } catch {
        this.dropStream(res);
      }
    }
  }

  /**
   * Unregisters a stream and clears its timer and listeners. Safe to call more
   * than once. Does not end the response.
   */
  removeStream(res: ServerResponse): void {
    const state = this.streams.get(res);
    if (state === undefined) return;
    this.streams.delete(res);
    if (state.timer !== undefined) clearTimeout(state.timer);
    state.timer = undefined;
    res.off('close', state.onClose);
    res.off('error', state.onError);
  }

  /** Ends every stream and clears all timers. The hub can be reused afterwards. */
  close(): void {
    for (const res of [...this.streams.keys()]) {
      this.removeStream(res);
      try {
        res.end();
      } catch {
        // The stream is already gone; nothing more to clean up.
      }
    }
  }

  /** Removes a stream that failed and destroys its socket. */
  private dropStream(res: ServerResponse): void {
    this.removeStream(res);
    try {
      res.destroy();
    } catch {
      // Already destroyed.
    }
  }

  /**
   * Arms the keep-alive timer for one stream. When it fires, an idle stream
   * (no write for `keepAliveMs`) gets a `:keep-alive` comment; a stream that
   * was written to meanwhile waits out the remainder of its idle period.
   */
  private scheduleKeepAlive(res: ServerResponse, state: StreamState, delay: number): void {
    const timer = setTimeout(() => {
      state.timer = undefined;
      if (!this.streams.has(res)) return;
      const idle = Date.now() - state.lastWrite;
      if (idle < this.keepAliveMs) {
        this.scheduleKeepAlive(res, state, this.keepAliveMs - idle);
        return;
      }
      try {
        res.write(':keep-alive\n\n');
        state.lastWrite = Date.now();
      } catch {
        this.dropStream(res);
        return;
      }
      this.scheduleKeepAlive(res, state, this.keepAliveMs);
    }, delay);
    // A pending keep-alive must not keep the process alive.
    timer.unref();
    state.timer = timer;
  }

  /** Writes one Update to one stream as an SSE event. */
  protected writeUpdate(res: ServerResponse, update: Update): void {
    res.write(`id: ${update.seq}\ndata: ${JSON.stringify(update)}\n\n`);
  }
}
