import type { Update } from '../shared/types.js';
import { bindHandleField, createHandleStore } from './handle.js';
import type { StorageResolver } from './handle.js';
import { renderPostLine } from './render.js';
import { SseClient } from './sse-client.js';
import { mergeUpdate } from './timeline.js';

/** Shown when the request never got an HTTP response (Requirement 1.12 keeps the typed text). */
export const NETWORK_ERROR_MESSAGE = 'The server could not be reached. Your text was kept; try again.';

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
  return `The server rejected the post (HTTP ${status}).`;
}

/** Returns the Update in an accepted-post response body, or null if it is not one. */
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
  const emptyNote = requireElement<HTMLElement>(doc, 'timeline-empty');
  const handlePrompt = requireElement<HTMLElement>(doc, 'handle-prompt');

  let display: Update[] = [];
  let inFlight = false;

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
  };
  bindHandleField(handleInput, handleStore, syncHandleGate);
  syncHandleGate();

  /** The "Timeline empty" note is visible exactly while the displayed Timeline has no Update. */
  const syncEmptyNote = (): void => {
    emptyNote.hidden = display.length > 0;
  };
  syncEmptyNote();

  const showError = (message: string): void => {
    errorBox.textContent = message;
  };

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
    // Milestone 1 shows post lines only; claim and resolve lines come with Milestone 2.
    if (update.kind === 'post') timeline.appendChild(renderPostLine(doc, update));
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
    if (appendedAtEnd) {
      appendLine(incoming);
    } else {
      renderAll(); // out-of-order arrival: rebuild so lines stay in seq order
    }
    if (stickToBottom) scrollToBottom();
  };

  const sse = createSse({
    onUpdate: accept,
    onReset: () => {
      display = [];
      renderAll();
      syncEmptyNote();
    },
    onStatus: (status) => {
      connection.textContent = status;
      connection.setAttribute('data-state', status); // styling hook; the text carries the meaning
    },
  });

  form.addEventListener('submit', (event: Event) => {
    event.preventDefault();
    if (inFlight || handleStore.isEmpty()) return;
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

  sse.start();
  return sse;
}

// Entry point: run when loaded in a page. Type-checking and non-browser imports skip this.
if (typeof document !== 'undefined' && typeof fetch === 'function') {
  startApp(document, (url, init) => fetch(url, init));
}
