import { deriveTaskView } from '../shared/tasks.js';
import type { TaskView } from '../shared/tasks.js';
import type { Update } from '../shared/types.js';

/**
 * In-memory Timeline: every accepted Update in ascending `seq` order, plus the
 * next Sequence_Number to assign.
 *
 * Stored Updates are never modified (Requirement 2.5). `append` stores a frozen
 * copy, so neither the caller's object nor any returned value can alter stored
 * state, and `current` and `since` return fresh arrays.
 */
export class TimelineStore {
  /** Ascending by seq. Index 0 holds seq 1. */
  private readonly entries: Update[] = [];
  private nextSeqValue = 1;
  /** Per Task: its Post_Update and the claim/resolve Entries that target it. */
  private readonly taskEntries = new Map<number, Update[]>();
  /** Derived views, one per Task. Recomputed by `deriveTaskView`, never edited. */
  private readonly taskViews = new Map<number, TaskView>();

  /**
   * @param initial Entries loaded from the Data_File, with seq 1..N in order.
   *   After construction `nextSeq` is N + 1 (Requirement 5.4).
   */
  constructor(initial: readonly Update[] = []) {
    for (const update of initial) {
      this.append(update);
    }
  }

  /** The Sequence_Number the next accepted Update must carry. */
  get nextSeq(): number {
    return this.nextSeqValue;
  }

  /**
   * Adds an accepted Update to the end of the Timeline. The Update's `seq`
   * must equal `nextSeq`, which keeps the series gapless and duplicate-free
   * (Requirements 2.1, 2.2). Throws on a violation, leaving the store unchanged.
   */
  append(update: Update): void {
    if (update.seq !== this.nextSeqValue) {
      throw new Error(
        `Cannot append seq ${update.seq}: expected seq ${this.nextSeqValue}`,
      );
    }
    const stored = Object.freeze({ ...update }) as Update;
    this.entries.push(stored);
    this.nextSeqValue += 1;
    this.indexTasks(stored);
  }

  /**
   * The derived view of Task `taskId`, or undefined when `taskId` is not a
   * Post_Update with `task: true`. Returns a fresh frozen copy, so callers
   * cannot alter the index.
   */
  taskView(taskId: number): TaskView | undefined {
    const view = this.taskViews.get(taskId);
    return view === undefined ? undefined : Object.freeze({ ...view });
  }

  /**
   * Keeps the Task index current after `stored` was appended. Only the Task an
   * Update concerns is re-derived, from the Entries that concern that Task. The
   * rules stay in `deriveTaskView`; other Entries cannot change its result.
   */
  private indexTasks(stored: Update): void {
    let taskId: number;
    if (stored.kind === 'post') {
      if (!stored.task) return;
      taskId = stored.seq;
      this.taskEntries.set(taskId, []);
    } else {
      taskId = stored.target;
    }

    const relevant = this.taskEntries.get(taskId);
    if (relevant === undefined) return; // claim or resolve of a non-Task
    relevant.push(stored);

    const view = deriveTaskView(relevant, taskId);
    if (view !== undefined) {
      this.taskViews.set(taskId, view);
    }
  }

  /** Every Update in ascending seq order, as a new array. */
  current(): readonly Update[] {
    return this.entries.slice();
  }

  /** Updates with `seq` greater than `k`, ascending, as a new array (Catch_Up). */
  since(k: number): readonly Update[] {
    // seq n lives at index n - 1, so the first Update after k is at index k.
    return this.entries.slice(Math.max(0, Math.floor(k)));
  }
}
