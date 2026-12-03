import type { TaskView } from '../shared/tasks.js';
import { handleKey } from '../shared/validation.js';

/**
 * What the task list shows for one Task (Requirements 11.3, 17.2 to 17.5). Pure; no DOM.
 *
 * - `claim`: a CLAIM control.
 * - `resolve`: a RESOLVE control and a Closing_Note field.
 * - `owner`: the Owner as text, with no RESOLVE control.
 * - `none`: no control.
 */
export type TaskControls =
  | { readonly kind: 'claim' }
  | { readonly kind: 'resolve' }
  | { readonly kind: 'owner'; readonly owner: string }
  | { readonly kind: 'none' };

/** The controls of one Task plus whether the Manager's ASSIGN row is shown (Requirement 26.4). */
export type TaskControlsDecision = TaskControls & { readonly assign: boolean };

const NONE: TaskControls = { kind: 'none' };

/**
 * Decide the controls for `view`, the current Handle `viewerHandle` and the Manager_Handle
 * `manager` (null when no Manager is configured).
 *
 * An open Task gets CLAIM only when the viewer Handle is non-empty after trimming
 * (Requirement 11.3). A claimed Task gets RESOLVE when the viewer's Handle_Key equals the
 * Owner's, and the Owner as text otherwise. A resolved Task gets nothing.
 *
 * `assign` is true only when a Manager is configured, the Task is `open` or `claimed`, the
 * viewer Handle is non-empty after trimming and its Handle_Key equals the Manager's
 * (Requirements 26.4 to 26.6). It is never true for a `resolved` Task.
 */
export function controlsFor(view: TaskView, viewerHandle: string, manager: string | null = null): TaskControlsDecision {
  const viewer = viewerHandle.trim();
  const assign =
    manager !== null &&
    view.state !== 'resolved' &&
    viewer !== '' &&
    handleKey(viewer) === handleKey(manager);
  return { ...baseControls(view, viewer), assign };
}

function baseControls(view: TaskView, viewer: string): TaskControls {
  switch (view.state) {
    case 'open':
      return viewer === '' ? NONE : { kind: 'claim' };
    case 'claimed': {
      const owner = view.owner ?? '';
      const ownerKey = view.ownerKey ?? handleKey(owner);
      if (viewer !== '' && handleKey(viewer) === ownerKey) return { kind: 'resolve' };
      return { kind: 'owner', owner };
    }
    case 'resolved':
      return NONE;
  }
}
