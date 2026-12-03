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

const NONE: TaskControls = { kind: 'none' };

/**
 * Decide the controls for `view` and the current Handle `viewerHandle`.
 *
 * An open Task gets CLAIM only when the viewer Handle is non-empty after trimming
 * (Requirement 11.3). A claimed Task gets RESOLVE when the viewer's Handle_Key equals the
 * Owner's, and the Owner as text otherwise. A resolved Task gets nothing.
 */
export function controlsFor(view: TaskView, viewerHandle: string): TaskControls {
  const viewer = viewerHandle.trim();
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
