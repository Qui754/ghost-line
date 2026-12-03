import type { ActionResult, PostUpdate, Update } from '../shared/types.js';
import { validateHandle, validateTaskFlag, validateText } from '../shared/validation.js';
import type { EntryWriter } from './data-file-io.js';
import type { TimelineStore } from './timeline-store.js';

/**
 * A post as received from a Browser_Client. Every field is untrusted, so the
 * fields are typed `unknown` and checked by the validators. A client-supplied
 * `seq` is accepted by the type and ignored (Requirement 2.7).
 */
export interface PostAction {
  kind: 'post';
  author: unknown;
  text: unknown;
  /** Absent means false (Requirement 1.3). */
  task?: unknown;
  /** Ignored. The server assigns every Sequence_Number. */
  seq?: unknown;
}

/** Actions the queue accepts. Claim and resolve are added by later tasks. */
export type PendingAction = PostAction;

/** Called once for each accepted Update, after the Timeline holds it (the SSE broadcast hook). */
export type AcceptedListener = (update: Update) => void;

export interface AppendQueueOptions {
  /** Persists each Entry and resolves only after the flush (Requirement 5.1). */
  writer: EntryWriter;
  /** Holds the Timeline and the next Sequence_Number. */
  store: TimelineStore;
  /** Called after an Update is flushed and stored. A throwing listener does not affect state. */
  onAccepted?: AcceptedListener;
  /** Time source for the `at` field. Defaults to the system clock. */
  now?: () => Date;
}

/** The `error` of a rejection caused by a failed Data_File write. The router maps it to a 5xx. */
export const WRITE_FAILURE_MESSAGE = 'The update could not be saved to the Data_File; nothing was changed';

/**
 * Single-writer critical section for every action. Actions run strictly one at
 * a time in arrival order, so concurrent requests get consecutive Sequence_Numbers
 * (Requirements 2.3, 5.8).
 *
 * For one action the queue (1) validates, (2) takes `store.nextSeq` as the
 * Sequence_Number, (3) writes and flushes the Entry, (4) appends the Update to
 * the store, (5) calls the listener. The Sequence_Number is only consumed in
 * step 4, after the flush is confirmed, so a rejection or write failure leaves
 * the store, the next Sequence_Number and the listener untouched (Requirements
 * 1.8, 2.4, 5.2).
 */
export class AppendQueue {
  private readonly writer: EntryWriter;
  private readonly store: TimelineStore;
  private readonly onAccepted: AcceptedListener | undefined;
  private readonly now: () => Date;
  /** Always resolves: `run` never rejects, so one failure cannot block later actions. */
  private tail: Promise<unknown> = Promise.resolve();

  constructor(options: AppendQueueOptions) {
    this.writer = options.writer;
    this.store = options.store;
    this.onAccepted = options.onAccepted;
    this.now = options.now ?? (() => new Date());
  }

  /** Queues the action and resolves with the accepted Update or the rejection reason. */
  enqueue(action: PendingAction): Promise<ActionResult<Update>> {
    const result = this.tail.then(() => this.run(action));
    this.tail = result;
    return result;
  }

  private async run(action: PendingAction): Promise<ActionResult<Update>> {
    try {
      return await this.runPost(action);
    } catch (error) {
      // Unexpected failure before the store changed (for example a bad clock).
      console.error('AppendQueue: unexpected error', error);
      return { ok: false, error: WRITE_FAILURE_MESSAGE };
    }
  }

  private async runPost(action: PostAction): Promise<ActionResult<Update>> {
    const author = validateHandle(action.author);
    if (!author.ok) {
      return { ok: false, error: author.error };
    }
    const text = validateText(action.text);
    if (!text.ok) {
      return { ok: false, error: text.error };
    }
    const task = validateTaskFlag(action.task);
    if (!task.ok) {
      return { ok: false, error: task.error };
    }

    // Built from validated fields only, so a client-supplied seq never reaches the Entry.
    const update: PostUpdate = {
      seq: this.store.nextSeq,
      kind: 'post',
      author: author.value,
      text: text.value,
      task: task.value,
      at: this.now().toISOString(),
    };

    try {
      await this.writer.append(update);
    } catch (error) {
      console.error('AppendQueue: Data_File write failed', error);
      return { ok: false, error: WRITE_FAILURE_MESSAGE };
    }

    // The queue is the only appender, so nextSeq still equals update.seq here.
    this.store.append(update);
    this.notify(update);
    return { ok: true, update };
  }

  private notify(update: Update): void {
    if (this.onAccepted === undefined) {
      return;
    }
    try {
      this.onAccepted(update);
    } catch (error) {
      // The Update is already durable and in the Timeline; a listener fault must not undo that.
      console.error('AppendQueue: onAccepted listener threw', error);
    }
  }
}
