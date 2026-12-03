import type { Update } from './types.js';
import { handleKey } from './validation.js';

export type TaskState = 'open' | 'claimed' | 'resolved';

/** Derived view of one Task. Never persisted; always computed from the Timeline. */
export interface TaskView {
  /** Task_Id: the seq of the Post_Update that is the Task. */
  taskId: number;
  text: string;
  /** Handle of the person who posted the Task. */
  author: string;
  postedAt: string;
  state: TaskState;
  /** Handle as typed by the claimer. Present when state is `claimed` or `resolved`. */
  owner?: string;
  /** handleKey(owner), used for ownership comparisons. */
  ownerKey?: string;
  /** Closing_Note. Present when state is `resolved`. */
  note?: string;
  /** seq of the accepted claim. Absent when the Task was assigned while open. */
  claimSeq?: number;
  /** seq of the latest accepted claim or assign: the Entry that made the current Owner. */
  ownerSeq?: number;
  resolveSeq?: number;
}

/**
 * Derive the view of the Task `taskId` from `entries`, a Timeline or a prefix
 * of one in ascending seq order. Pure and total.
 *
 * Returns undefined when `taskId` does not identify a Post_Update with
 * `task: true`. Otherwise the fold starts `open`. The first accepted claim
 * (a later Entry that targets the Task while it is open) moves it to `claimed`
 * and records the Owner. The first accepted resolve (a later Entry that targets
 * the Task while it is claimed, from a Handle with the Owner's Handle_Key)
 * moves it to `resolved` and records the Closing_Note. An assign that targets the
 * Task while it is open or claimed makes it `claimed` with the Assignee as
 * Owner. Every other claim, resolve or assign Entry is ignored.
 */
export function deriveTaskView(
  entries: readonly Update[],
  taskId: number,
): TaskView | undefined {
  let view: TaskView | undefined;

  for (const entry of entries) {
    if (view === undefined) {
      if (entry.seq === taskId && entry.kind === 'post' && entry.task) {
        view = {
          taskId,
          text: entry.text,
          author: entry.author,
          postedAt: entry.at,
          state: 'open',
        };
      }
      continue;
    }

    if (entry.kind === 'claim') {
      if (entry.target === taskId && view.state === 'open' && entry.seq > taskId) {
        view.state = 'claimed';
        view.owner = entry.author;
        view.ownerKey = handleKey(entry.author);
        view.claimSeq = entry.seq;
        view.ownerSeq = entry.seq;
      }
    } else if (entry.kind === 'assign') {
      if (entry.target === taskId && view.state !== 'resolved' && entry.seq > taskId) {
        view.state = 'claimed';
        view.owner = entry.assignee;
        view.ownerKey = handleKey(entry.assignee);
        view.ownerSeq = entry.seq;
      }
    } else if (entry.kind === 'resolve') {
      if (
        entry.target === taskId &&
        view.state === 'claimed' &&
        entry.seq > taskId &&
        handleKey(entry.author) === view.ownerKey
      ) {
        view.state = 'resolved';
        view.note = entry.note;
        view.resolveSeq = entry.seq;
      }
    }
  }

  return view;
}
