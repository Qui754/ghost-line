import type { AssignUpdate, ClaimUpdate, PostUpdate, ResolveUpdate } from '../shared/types.js';
import type { TaskState, TaskView } from '../shared/tasks.js';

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
  /** Local time of day as displayed, `HH:MM:SS` (24-hour); the raw `at` value if it cannot be parsed. */
  readonly time: string;
  /** Timestamp as stored (ISO 8601 UTC). Shown as the tooltip of the time. */
  readonly iso: string;
  readonly text: string;
  /** `[TASK]` when the Update is a Task, otherwise null. */
  readonly marker: string | null;
  /** Task_State shown on the line (`open` for a new Task), otherwise null. */
  readonly state: string | null;
}

/** Marker shown on a Task line. */
export const TASK_MARKER = '[TASK]';

const pad2 = (n: number): string => String(n).padStart(2, '0');

/**
 * Formats an ISO timestamp as the viewer's local time of day, `HH:MM:SS` (24-hour,
 * zero-padded). Uses the Date's local getters, so it follows whatever time zone the
 * runtime has. Returns the input unchanged when it is not a parseable date.
 */
export function formatLocalTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

/**
 * Build the line model for a Post_Update. Pure; no DOM or browser globals.
 * `state` is the current Task_State of a Task post (Requirement 17.1); it defaults to `open`,
 * the state of a Task with no accepted claim.
 */
export function postLine(update: PostUpdate, state: TaskState = 'open'): PostLine {
  return {
    seq: `#${update.seq}`,
    handle: update.author,
    time: formatLocalTime(update.at),
    iso: update.at,
    text: update.text,
    marker: update.task ? TASK_MARKER : null,
    state: update.task ? state : null,
  };
}

/** Plain-text form of a post line: `#7 HH:MM:SS <handle>: [TASK] open <text>`. */
export function formatPostLine(update: PostUpdate, state: TaskState = 'open'): string {
  const line = postLine(update, state);
  const parts = [line.seq, line.time, `${line.handle}:`];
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
export function renderPostLine(doc: ElementFactory, update: PostUpdate, state: TaskState = 'open'): HTMLElement {
  const line = postLine(update, state);
  const row = doc.createElement('div');

  const addSpan = (className: string, content: string, tooltip?: string): void => {
    const span = doc.createElement('span');
    span.className = className;
    span.textContent = content;
    if (tooltip !== undefined) span.setAttribute('title', tooltip);
    row.appendChild(span);
    row.appendChild(textSeparator(doc));
  };

  addSpan('seq', line.seq);
  addSpan('at', line.time, line.iso);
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

/** Line model for a Claim_Update: #8 HH:MM:SS Ana: CLAIM #3. */
export interface ClaimLine {
  readonly seq: string;
  readonly handle: string;
  readonly time: string;
  readonly iso: string;
  /** Label of the action, CLAIM. */
  readonly label: string;
  /** Task_Id the claim targets, as displayed, e.g. #3. */
  readonly target: string;
}

/** Line model for a Resolve_Update: #9 HH:MM:SS Ana: RESOLVE #3 <note>. */
export interface ResolveLine {
  readonly seq: string;
  readonly handle: string;
  readonly time: string;
  readonly iso: string;
  readonly label: string;
  readonly target: string;
  /** Closing_Note. */
  readonly note: string;
}

/** Row model for one Task in the task list (Requirement 17.1). */
export interface TaskRow {
  /** Task_Id as displayed, e.g. #3. */
  readonly id: string;
  readonly text: string;
  /** Handle that posted the Task. */
  readonly author: string;
  readonly state: TaskState;
  /** Owner as typed by the claimer, or null while the Task is open. */
  readonly owner: string | null;
  /** Closing_Note, or null until the Task is resolved. */
  readonly note: string | null;
}

export const CLAIM_LABEL = 'CLAIM';
export const RESOLVE_LABEL = 'RESOLVE';

/** Build the line model for a Claim_Update. Pure. */
export function claimLine(update: ClaimUpdate): ClaimLine {
  return {
    seq: `#${update.seq}`,
    handle: update.author,
    time: formatLocalTime(update.at),
    iso: update.at,
    label: CLAIM_LABEL,
    target: `#${update.target}`,
  };
}

/** Build the line model for a Resolve_Update. Pure. */
export function resolveLine(update: ResolveUpdate): ResolveLine {
  return {
    seq: `#${update.seq}`,
    handle: update.author,
    time: formatLocalTime(update.at),
    iso: update.at,
    label: RESOLVE_LABEL,
    target: `#${update.target}`,
    note: update.note,
  };
}

/** Build the row model for a TaskView. Pure. */
export function taskRow(view: TaskView): TaskRow {
  return {
    id: `#${view.taskId}`,
    text: view.text,
    author: view.author,
    state: view.state,
    owner: view.owner ?? null,
    note: view.note ?? null,
  };
}

/** Plain-text form of a claim line: #8 HH:MM:SS Ana: CLAIM #3. */
export function formatClaimLine(update: ClaimUpdate): string {
  const line = claimLine(update);
  return [line.seq, line.time, `${line.handle}:`, line.label, line.target].join(' ');
}

/** Plain-text form of a resolve line: #9 HH:MM:SS Ana: RESOLVE #3 <note>. */
export function formatResolveLine(update: ResolveUpdate): string {
  const line = resolveLine(update);
  return [line.seq, line.time, `${line.handle}:`, line.label, line.target, line.note].join(' ');
}

/** Task_State as shown in a task row: `[OPEN]`, `[CLAIMED]` or `[RESOLVED]`. */
export function taskStateLabel(state: TaskState): string {
  return `[${state.toUpperCase()}]`;
}

/** Separator between the poster and the Owner on the second line of a task row. */
export const META_SEPARATOR = ' · ';

/**
 * The lines of a task row, as plain text:
 *
 *   #<id> [<STATE>] <text>
 *   posted by <poster> · owner: <owner>   (owner part only when claimed or resolved)
 *   note: <closing note>                  (only when resolved)
 */
export function taskRowLines(view: TaskView): string[] {
  const row = taskRow(view);
  const lines = [`${row.id} ${taskStateLabel(row.state)} ${row.text}`];
  let meta = `posted by ${row.author}`;
  if (row.owner !== null) meta += `${META_SEPARATOR}owner: ${row.owner}`;
  lines.push(meta);
  if (row.note !== null) lines.push(`note: ${row.note}`);
  return lines;
}

/** Plain-text form of a task row: the lines of `taskRowLines`, joined by newlines. */
export function formatTaskRow(view: TaskView): string {
  return taskRowLines(view).join('\n');
}

/** Appends `<span class=className>content</span>` and a separating space to `row`. */
function appendSpan(doc: ElementFactory, row: HTMLElement, className: string, content: string, tooltip?: string): void {
  const span = doc.createElement('span');
  span.className = className;
  span.textContent = content;
  if (tooltip !== undefined) span.setAttribute('title', tooltip);
  row.appendChild(span);
  row.appendChild(textSeparator(doc));
}

/** Build a DOM element for a claim line. `textContent` only, so Handles render as literal text. */
export function renderClaimLine(doc: ElementFactory, update: ClaimUpdate): HTMLElement {
  const line = claimLine(update);
  const row = doc.createElement('div');
  appendSpan(doc, row, 'seq', line.seq);
  appendSpan(doc, row, 'at', line.time, line.iso);
  appendSpan(doc, row, 'handle', `${line.handle}:`);
  appendSpan(doc, row, 'action', line.label);
  const target = doc.createElement('span');
  target.className = 'target';
  target.textContent = line.target;
  row.appendChild(target);
  return row;
}

/** Build a DOM element for a resolve line, with the Closing_Note. `textContent` only. */
export function renderResolveLine(doc: ElementFactory, update: ResolveUpdate): HTMLElement {
  const line = resolveLine(update);
  const row = doc.createElement('div');
  appendSpan(doc, row, 'seq', line.seq);
  appendSpan(doc, row, 'at', line.time, line.iso);
  appendSpan(doc, row, 'handle', `${line.handle}:`);
  appendSpan(doc, row, 'action', line.label);
  appendSpan(doc, row, 'target', line.target);
  const note = doc.createElement('span');
  note.className = 'note';
  note.textContent = line.note;
  row.appendChild(note);
  return row;
}

/**
 * Build a DOM element for an assign line. Minimal placeholder; tasks 26.1, 33.3 and
 * 33.4 replace it with the final behavior. `textContent` only.
 */
export function renderAssignLine(doc: ElementFactory, update: AssignUpdate): HTMLElement {
  const row = doc.createElement('div');
  appendSpan(doc, row, 'seq', `#${update.seq}`);
  appendSpan(doc, row, 'at', formatLocalTime(update.at), update.at);
  appendSpan(doc, row, 'handle', `${update.author}:`);
  appendSpan(doc, row, 'action', 'ASSIGN');
  appendSpan(doc, row, 'target', `#${update.target}`);
  const assignee = doc.createElement('span');
  assignee.className = 'assignee';
  assignee.textContent = update.assignee;
  row.appendChild(assignee);
  return row;
}

/** Appends a `<span>` with the given class and text to `parent`, with no separator. */
function appendText(doc: ElementFactory, parent: HTMLElement, className: string, content: string): void {
  const span = doc.createElement('span');
  if (className !== '') span.className = className;
  span.textContent = content;
  parent.appendChild(span);
}

/**
 * Build a DOM element for a task-list row, one `<div>` per line of `taskRowLines`:
 *
 *   #<id> [<STATE>] <text>
 *   posted by <poster> · owner: <owner>   (owner part only when claimed or resolved)
 *   note: <closing note>                  (only when resolved)
 *
 * The caller adds the CLAIM or RESOLVE controls after these lines. `textContent` only.
 */
export function renderTaskRow(doc: ElementFactory, view: TaskView): HTMLElement {
  const row = taskRow(view);
  const el = doc.createElement('div');
  el.className = 'task-row';

  const title = doc.createElement('div');
  title.className = 'task-title';
  appendText(doc, title, 'seq', row.id);
  appendText(doc, title, '', ' ');
  appendText(doc, title, 'task-state', taskStateLabel(row.state));
  appendText(doc, title, '', ' ');
  appendText(doc, title, 'text', row.text);
  el.appendChild(title);

  const meta = doc.createElement('div');
  meta.className = 'task-meta';
  appendText(doc, meta, '', 'posted by ');
  appendText(doc, meta, 'handle', row.author);
  if (row.owner !== null) {
    appendText(doc, meta, '', `${META_SEPARATOR}owner: `);
    appendText(doc, meta, 'owner', row.owner);
  }
  el.appendChild(meta);

  if (row.note !== null) {
    const note = doc.createElement('div');
    note.className = 'task-note';
    appendText(doc, note, '', 'note: ');
    appendText(doc, note, 'note', row.note);
    el.appendChild(note);
  }
  return el;
}