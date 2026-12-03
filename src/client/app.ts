import { deriveTaskView } from '../shared/tasks.js';
import type { TaskView } from '../shared/tasks.js';
import type { Update } from '../shared/types.js';
import { controlsFor } from './controls.js';
import { bindHandleField, createHandleStore } from './handle.js';
import type { StorageResolver } from './handle.js';
import { renderAssignLine, renderClaimLine, renderPostLine, renderResolveLine, renderTaskRow } from './render.js';
import { SseClient } from './sse-client.js';
import { mergeUpdate } from './timeline.js';

/** Shown when the request never got an HTTP response (Requirement 1.12 keeps the typed text). */
export const NETWORK_ERROR_MESSAGE = 'The server could not be reached. Your text was kept; try again.';

/** Shown when a claim or resolve never got an HTTP response. */
export const NETWORK_ERROR_ACTION_MESSAGE = 'The server could not be reached. Try again.';

/** The slice of `fetch` the app uses, so a test can inject one. */
export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

function requireElement<T extends HTMLElement>(doc: Document, id: string): T {
  const el = doc.getElementById(id);
  if (el === null) throw new Error(`Ghost Line: element #${id} is missing from the page`);
  return el as T;
}

/** Extracts the server's `{ error }` message, or builds a generic one from the status. */
function errorMessageFrom(status: number, bodyText: string): string {
  try {
    const parsed: unknown = JSON.parse(bodyText);
    if (typeof parsed === 'object' && parsed !== null) {
      const message = (parsed as { error?: unknown }).error;
      if (typeof message === 'string' && message !== '') return message;
    }
  } catch {
    // fall through to the generic message
  }
  return `The server rejected the request (HTTP ${status}).`;
}

/** Returns the Update in an accepted-action response body, or null if it is not one. */
function updateFrom(bodyText: string): Update | null {
  try {
    const parsed: unknown = JSON.parse(bodyText);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { seq, kind } = parsed as { seq?: unknown; kind?: unknown };
    if (typeof seq !== 'number' || !Number.isInteger(seq) || seq < 1) return null;
    if (kind !== 'post' && kind !== 'claim' && kind !== 'resolve') return null;
    return parsed as Update;
  } catch {
    return null;
  }
}

/**
 * Wires the page to the server: the post form, the SSE stream, the Timeline and the
 * Connection_Indicator. Returns the SSE client so a caller can stop it.
 *
 * The displayed Timeline lives in `display`. Every Update, whether it arrives over SSE
 * or in the reply to this browser's own POST, goes through `mergeUpdate`, so it is
 * placed in `seq` order and a repeat is discarded (Requirements 3.4, 3.6).
 */
export function startApp(
  doc: Document,
  fetchFn: FetchLike,
  createSse = (opts: ConstructorParameters<typeof SseClient>[0]) => new SseClient(opts),
  resolveStorage?: StorageResolver,
): SseClient {
  const form = requireElement<HTMLFormElement>(doc, 'post-form');
  const handleInput = requireElement<HTMLInputElement>(doc, 'handle');
  const textInput = requireElement<HTMLInputElement>(doc, 'text');
  const taskInput = requireElement<HTMLInputElement>(doc, 'task');
  const button = requireElement<HTMLButtonElement>(doc, 'post-button');
  const timeline = requireElement<HTMLElement>(doc, 'timeline');
  const connection = requireElement<HTMLElement>(doc, 'connection');
  const errorBox = requireElement<HTMLElement>(doc, 'error');
  const errorRegion = requireElement<HTMLElement>(doc, 'error-region');
  const errorDismiss = requireElement<HTMLButtonElement>(doc, 'error-dismiss');
  const tasksEl = requireElement<HTMLElement>(doc, 'tasks');
  const tasksEmpty = requireElement<HTMLElement>(doc, 'tasks-empty');
  const emptyNote = requireElement<HTMLElement>(doc, 'timeline-empty');
  const handlePrompt = requireElement<HTMLElement>(doc, 'handle-prompt');

  let display: Update[] = [];
  let inFlight = false;
  /** Task_Ids with a claim or resolve request in progress; their controls stay disabled (Requirement 17.7). */
  const pendingTasks = new Set<number>();
  /** Closing_Note text typed per Task, kept across re-renders of the task list. */
  const noteDrafts = new Map<number, string>();

  const handleStore = createHandleStore(resolveStorage);

  /**
   * The post control is enabled only while no post is in flight and the Handle is not empty
   * after trimming; the prompt to enter a Handle shows exactly while it is empty
   * (Requirement 11.3). Claim and resolve controls are gated the same way when they exist.
   */
  const syncHandleGate = (): void => {
    const missing = handleStore.isEmpty();
    button.disabled = inFlight || missing;
    handlePrompt.hidden = !missing;
    renderTasks(); // the controls depend on the current Handle (Requirements 11.3, 17.1)
  };
  bindHandleField(handleInput, handleStore, syncHandleGate);
  syncHandleGate();

  /** The "Timeline empty" note is visible exactly while the displayed Timeline has no Update. */
  const syncEmptyNote = (): void => {
    emptyNote.hidden = display.length > 0;
  };
  syncEmptyNote();

  /** Shows a rejection in the ERROR region, or hides the region for an empty message (Requirement 17.9). */
  const showError = (message: string): void => {
    errorBox.textContent = message;
    errorRegion.hidden = message === '';
  };
  errorDismiss.addEventListener('click', () => showError(''));

  const isNearBottom = (): boolean => {
    const scroller = doc.scrollingElement;
    if (!scroller) return true;
    return scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 40;
  };

  const scrollToBottom = (): void => {
    const scroller = doc.scrollingElement;
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  };

  const appendLine = (update: Update): void => {
    if (update.kind === 'post') {
      const state = update.task ? deriveTaskView(display, update.seq)?.state : undefined;
      timeline.appendChild(renderPostLine(doc, update, state));
    } else if (update.kind === 'claim') {
      timeline.appendChild(renderClaimLine(doc, update));
    } else if (update.kind === 'assign') {
      timeline.appendChild(renderAssignLine(doc, update));
    } else {
      timeline.appendChild(renderResolveLine(doc, update));
    }
  };

  const renderAll = (): void => {
    timeline.textContent = '';
    for (const update of display) appendLine(update);
  };

  /** Merge one Update into the display and show it. New lines go at the bottom. */
  const accept = (incoming: Update): void => {
    const merged = mergeUpdate(display, incoming);
    if (merged === display) return; // duplicate
    const stickToBottom = isNearBottom();
    const appendedAtEnd = merged[merged.length - 1] === incoming;
    display = merged;
    syncEmptyNote();
    // A claim or resolve changes the Task_State shown on an earlier line, so it rebuilds the lines too.
    if (appendedAtEnd && incoming.kind === 'post') {
      appendLine(incoming);
    } else {
      renderAll(); // out-of-order arrival or a state change: rebuild so lines stay correct
    }
    renderTasks();
    if (stickToBottom) scrollToBottom();
  };

  const sse = createSse({
    onUpdate: accept,
    onReset: () => {
      display = [];
      renderAll();
      syncEmptyNote();
      renderTasks();
    },
    onStatus: (status) => {
      connection.textContent = status;
      connection.setAttribute('data-state', status); // styling hook; the text carries the meaning
    },
  });

  form.addEventListener('submit', (event: Event) => {
    event.preventDefault();
    if (inFlight || handleStore.isEmpty()) return;
    showError('');
    inFlight = true;
    syncHandleGate();
    void submitPost().finally(() => {
      inFlight = false;
      syncHandleGate();
    });
  });

  async function submitPost(): Promise<void> {
    const body = JSON.stringify({
      author: handleStore.get(),
      text: textInput.value,
      task: taskInput.checked,
    });
    let response: Awaited<ReturnType<FetchLike>>;
    let bodyText: string;
    try {
      response = await fetchFn('/api/posts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      bodyText = await response.text();
    } catch {
      showError(NETWORK_ERROR_MESSAGE);
      return;
    }
    if (!response.ok) {
      showError(errorMessageFrom(response.status, bodyText));
      return;
    }
    // Accepted: clear the text field, keep the Handle (Requirement 1.11), untick Task.
    showError('');
    textInput.value = '';
    taskInput.checked = false;
    const update = updateFrom(bodyText);
    if (update !== null) accept(update);
    textInput.focus();
  }

  /**
   * Sends a claim or resolve for `taskId` and reports whether it was accepted. The Task's controls
   * are disabled while the request is in progress (Requirement 17.7). A rejection, such as
   * `already claimed by <Owner>`, goes to the ERROR region (Requirements 13.7, 13.8).
   */
  async function submitTaskAction(url: string, taskId: number, fields: Record<string, unknown>): Promise<boolean> {
    if (pendingTasks.has(taskId) || handleStore.isEmpty()) return false;
    showError('');
    pendingTasks.add(taskId);
    renderTasks();
    try {
      let response: Awaited<ReturnType<FetchLike>>;
      let bodyText: string;
      try {
        response = await fetchFn(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ author: handleStore.get(), target: taskId, ...fields }),
        });
        bodyText = await response.text();
      } catch {
        showError(NETWORK_ERROR_ACTION_MESSAGE);
        return false;
      }
      if (!response.ok) {
        showError(errorMessageFrom(response.status, bodyText));
        return false;
      }
      const update = updateFrom(bodyText);
      if (update !== null) accept(update);
      return true;
    } finally {
      pendingTasks.delete(taskId);
      renderTasks();
    }
  }

  /** Builds the controls of one task row from `controlsFor` (Requirements 17.2 to 17.5, 17.8). */
  function renderControls(view: TaskView): HTMLElement | null {
    const controls = controlsFor(view, handleStore.get());
    const busy = pendingTasks.has(view.taskId);
    if (controls.kind === 'claim') {
      const claim = doc.createElement('button');
      claim.type = 'button';
      claim.className = 'claim-button';
      claim.textContent = 'CLAIM';
      claim.setAttribute('aria-label', `CLAIM task #${view.taskId}`);
      claim.disabled = busy;
      claim.addEventListener('click', () => {
        void submitTaskAction('/api/claims', view.taskId, {});
      });
      return claim;
    }
    if (controls.kind === 'resolve') {
      const form = doc.createElement('form');
      form.className = 'resolve-form';
      form.autocomplete = 'off';
      const label = doc.createElement('label');
      label.textContent = 'Closing note';
      const field = doc.createElement('input');
      field.type = 'text';
      field.className = 'note-field';
      field.id = `note-${view.taskId}`;
      field.autocomplete = 'off';
      field.value = noteDrafts.get(view.taskId) ?? '';
      field.disabled = busy;
      label.htmlFor = field.id;
      field.addEventListener('input', () => noteDrafts.set(view.taskId, field.value));
      const resolve = doc.createElement('button');
      resolve.type = 'submit';
      resolve.className = 'resolve-button';
      resolve.textContent = 'RESOLVE';
      resolve.setAttribute('aria-label', `RESOLVE task #${view.taskId}`);
      resolve.disabled = busy;
      form.append(label, field, resolve);
      form.addEventListener('submit', (event: Event) => {
        event.preventDefault();
        void submitTaskAction('/api/resolves', view.taskId, { note: field.value }).then((accepted) => {
          if (accepted) noteDrafts.delete(view.taskId);
        });
      });
      return form;
    }
    return null; // owner text is part of the row; resolved and signed-out viewers get no control
  }

  /**
   * Recomputes every TaskView from the displayed Timeline and rebuilds the task list
   * (Requirements 15.5, 17.1, 17.6). Called whenever the Timeline or the Handle changes.
   */
  function renderTasks(): void {
    const active = doc.activeElement;
    const focusedId = active instanceof HTMLElement && tasksEl.contains(active) ? active.id : '';
    tasksEl.textContent = '';
    let count = 0;
    for (const update of display) {
      if (update.kind !== 'post' || !update.task) continue;
      const view = deriveTaskView(display, update.seq);
      if (view === undefined) continue;
      count += 1;
      const row = renderTaskRow(doc, view);
      const controls = renderControls(view);
      if (controls !== null) row.appendChild(controls);
      tasksEl.appendChild(row);
    }
    tasksEmpty.hidden = count > 0;
    if (focusedId !== '') doc.getElementById(focusedId)?.focus(); // keep typing in a Closing_Note field
  }

  renderTasks();
  sse.start();
  return sse;
}

// Entry point: run when loaded in a page. Type-checking and non-browser imports skip this.
if (typeof document !== 'undefined' && typeof fetch === 'function') {
  startApp(document, (url, init) => fetch(url, init));
}
