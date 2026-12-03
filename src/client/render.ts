import type { PostUpdate } from '../shared/types.js';

/**
 * Pure line model for a Post_Update (Requirements 1.9, 1.10).
 *
 * Every field is plain text. Nothing here is HTML: the DOM wrapper below sets
 * `textContent` only, so server-supplied Handles and text are never parsed as markup.
 * Milestone 2 extends rendering to claim/resolve lines and TaskView rows by adding
 * sibling model/function pairs; this model stays as the post-line shape.
 */
export interface PostLine {
  /** Sequence_Number as displayed, e.g. `#7`. */
  readonly seq: string;
  readonly handle: string;
  /** Timestamp as stored (ISO 8601 UTC). */
  readonly timestamp: string;
  readonly text: string;
  /** `[TASK]` when the Update is a Task, otherwise null. */
  readonly marker: string | null;
  /** Task_State shown on the line (`open` for a new Task), otherwise null. */
  readonly state: string | null;
}

/** Marker shown on a Task line. */
export const TASK_MARKER = '[TASK]';

/** Build the line model for a Post_Update. Pure; no DOM or browser globals. */
export function postLine(update: PostUpdate): PostLine {
  return {
    seq: `#${update.seq}`,
    handle: update.author,
    timestamp: update.at,
    text: update.text,
    marker: update.task ? TASK_MARKER : null,
    state: update.task ? 'open' : null,
  };
}

/** Plain-text form of a post line: `#7 <timestamp> <handle>: [TASK] open <text>`. */
export function formatPostLine(update: PostUpdate): string {
  const line = postLine(update);
  const parts = [line.seq, line.timestamp, `${line.handle}:`];
  if (line.marker !== null) parts.push(line.marker);
  if (line.state !== null) parts.push(line.state);
  parts.push(line.text);
  return parts.join(' ');
}

/** Minimal slice of `Document` the DOM wrapper needs, so it can be injected in tests. */
export interface ElementFactory {
  createElement(tag: 'div' | 'span'): HTMLElement;
}

/**
 * Build a DOM element for a post line. Uses `createElement` and `textContent` only,
 * never `innerHTML`, so Handle and text render as literal text (XSS-safe).
 * `doc` is injected; no browser global is read at import or call time.
 */
export function renderPostLine(doc: ElementFactory, update: PostUpdate): HTMLElement {
  const line = postLine(update);
  const row = doc.createElement('div');

  const addSpan = (className: string, content: string): void => {
    const span = doc.createElement('span');
    span.className = className;
    span.textContent = content;
    row.appendChild(span);
    row.appendChild(textSeparator(doc));
  };

  addSpan('seq', line.seq);
  addSpan('at', line.timestamp);
  addSpan('handle', `${line.handle}:`);
  if (line.marker !== null) addSpan('task-marker', line.marker);
  if (line.state !== null) addSpan('task-state', line.state);
  const text = doc.createElement('span');
  text.className = 'text';
  text.textContent = line.text;
  row.appendChild(text);
  return row;
}

function textSeparator(doc: ElementFactory): HTMLElement {
  const sep = doc.createElement('span');
  sep.textContent = ' ';
  return sep;
}
