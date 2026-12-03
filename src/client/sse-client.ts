import type { Update } from '../shared/types.js';

/** Text shown by the Connection_Indicator (Requirements 4.6, 4.7). */
export type ConnectionStatus = 'connected' | 'reconnecting';

/** The slice of the browser `EventSource` this wrapper uses, so tests can inject a fake. */
export interface EventSourceLike {
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  addEventListener(type: 'reset', listener: (ev: unknown) => void): void;
  close(): void;
  readonly readyState: number;
}

export type EventSourceFactory = (url: string) => EventSourceLike;

export interface SseClientOptions {
  /** Called once per Update, in strictly ascending, gap-free `seq` order. */
  onUpdate: (update: Update) => void;
  /** Called when the server says the displayed Timeline must be discarded (Requirement 4.5). */
  onReset: () => void;
  /** Called when the Connection_Indicator text changes. */
  onStatus: (status: ConnectionStatus) => void;
  /** Defaults to the browser `EventSource`. Looked up lazily, so importing this module needs no browser globals. */
  createEventSource?: EventSourceFactory;
  /** Delay before reopening after an error. Must stay at or below 5000 (Requirement 4.8). Default 3000. */
  retryMs?: number;
  /** Timer functions, injectable for tests. Default to the global ones. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** Default `/api/events`. */
  endpoint?: string;
}

const DEFAULT_ENDPOINT = '/api/events';
const DEFAULT_RETRY_MS = 3000;

function defaultFactory(url: string): EventSourceLike {
  return new EventSource(url) as unknown as EventSourceLike;
}

/**
 * Wraps one `EventSource` and keeps `Last_Seen_Number` in memory.
 *
 * - Opens `/api/events?since=0` on `start()` (Requirements 3.1, 4.2).
 * - Passes an Update on only when `seq === lastSeen + 1`. Older or duplicate
 *   numbers are ignored (3.6).
 * - A gap (`seq > lastSeen + 1`) closes the stream and reopens it at
 *   `?since=<lastSeen>` (3.7).
 * - A `reset` event clears the display through `onReset`, sets `lastSeen` to 0 and
 *   reopens at `?since=0` (4.5).
 * - `open` reports `connected`. `error` reports `reconnecting` at once (4.6, 4.7), then
 *   the wrapper closes the stream and reopens it itself at `?since=<lastSeen>` after
 *   `retryMs` (4.3, 4.8). It does not rely on the browser's automatic reconnect, which
 *   would reuse the original URL, and that URL's `since` value takes precedence over
 *   `Last-Event-ID` on the server.
 *
 * No DOM access: the app wires the callbacks to the page.
 */
export class SseClient {
  private readonly opts: SseClientOptions;
  private source: EventSourceLike | null = null;
  private retryTimer: unknown = null;
  private lastSeenNumber = 0;
  private status: ConnectionStatus | null = null;
  private running = false;

  constructor(opts: SseClientOptions) {
    this.opts = opts;
  }

  /** The Last_Seen_Number held in memory. */
  get lastSeen(): number {
    return this.lastSeenNumber;
  }

  /** Opens the stream from the current Last_Seen_Number (0 on load). Does nothing if already started. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.open();
  }

  /** Closes the stream and cancels any pending reconnect. */
  stop(): void {
    this.running = false;
    this.closeSource();
    this.cancelRetry();
  }

  private open(): void {
    this.cancelRetry();
    this.closeSource();
    const endpoint = this.opts.endpoint ?? DEFAULT_ENDPOINT;
    const create = this.opts.createEventSource ?? defaultFactory;
    const source = create(`${endpoint}?since=${this.lastSeenNumber}`);
    this.source = source;

    // Handlers of a source that has been replaced or closed must do nothing.
    const isCurrent = (): boolean => this.running && this.source === source;

    source.onopen = () => {
      if (!isCurrent()) return;
      this.setStatus('connected');
    };
    source.onmessage = (ev) => {
      if (!isCurrent()) return;
      this.handleMessage(ev.data);
    };
    source.addEventListener('reset', () => {
      if (!isCurrent()) return;
      this.lastSeenNumber = 0;
      this.opts.onReset();
      this.open();
    });
    source.onerror = () => {
      if (!isCurrent()) return;
      this.setStatus('reconnecting');
      // Take over from the browser's own retry so the reconnect uses the current Last_Seen_Number.
      this.closeSource();
      this.scheduleRetry();
    };
  }

  private handleMessage(data: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }
    if (typeof parsed !== 'object' || parsed === null) return;
    const seq = (parsed as { seq?: unknown }).seq;
    if (typeof seq !== 'number' || !Number.isInteger(seq) || seq < 1) return;

    if (seq <= this.lastSeenNumber) return; // duplicate or already seen
    if (seq > this.lastSeenNumber + 1) {
      this.open(); // gap: Catch_Up from Last_Seen_Number
      return;
    }
    this.lastSeenNumber = seq;
    this.opts.onUpdate(parsed as Update);
  }

  private setStatus(status: ConnectionStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.opts.onStatus(status);
  }

  private scheduleRetry(): void {
    if (this.retryTimer !== null) return;
    const set = this.opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.retryTimer = set(() => {
      this.retryTimer = null;
      if (this.running) this.open();
    }, this.opts.retryMs ?? DEFAULT_RETRY_MS);
  }

  private cancelRetry(): void {
    if (this.retryTimer === null) return;
    const clear = this.opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    clear(this.retryTimer);
    this.retryTimer = null;
  }

  private closeSource(): void {
    const source = this.source;
    this.source = null;
    if (source !== null) source.close();
  }
}
