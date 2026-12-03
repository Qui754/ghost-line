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
  /** `[TASK]` when the Update is a Task, otherwise null. The line never shows a Task_State. */
  readonly marker: string | null;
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
 * A Task post shows the `[TASK]` marker and no Task_State; the state lives in the task list.
 */
export function postLine(update: PostUpdate): PostLine {
  return {
    seq: `#${update.seq}`,
    handle: update.author,
    time: formatLocalTime(update.at),
    iso: update.at,
    text: update.text,
    marker: update.task ? TASK_MARKER : null,
  };
}

/** Plain-text form of a post line: `#7 HH:MM:SS <handle>: [TASK] <text>`. */
export function formatPostLine(update: PostUpdate): string {
  const line = postLine(update);
  const parts = [line.seq, line.time, `${line.handle}:`];
  if (line.marker !== null) parts.push(line.marker);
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

/** Line model for a Claim_Update: #8 HH:MM:SS Ana CLAIMED #3. */
export interface ClaimLine {
  readonly seq: string;
  readonly handle: string;
  readonly time: string;
  readonly iso: string;
  /** Label of the action, CLAIMED. */
  readonly label: string;
  /** Task_Id the claim targets, as displayed, e.g. #3. */
  readonly target: string;
}

/** Line model for a Resolve_Update: #9 HH:MM:SS Ana RESOLVED #3: <note>. */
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

export const CLAIMED_LABEL = 'CLAIMED';
export const RESOLVED_LABEL = 'RESOLVED';
export const ASSIGNED_LABEL = 'ASSIGNED';

/** Build the line model for a Claim_Update. Pure. */
export function claimLine(update: ClaimUpdate): ClaimLine {
  return {
    seq: `#${update.seq}`,
    handle: update.author,
    time: formatLocalTime(update.at),
    iso: update.at,
    label: CLAIMED_LABEL,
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
    label: RESOLVED_LABEL,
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

/** Plain-text form of a claim line: #8 HH:MM:SS Ana CLAIMED #3. */
export function formatClaimLine(update: ClaimUpdate): string {
  const line = claimLine(update);
  return [line.seq, line.time, line.handle, line.label, line.target].join(' ');
}

/** Plain-text form of a resolve line: #9 HH:MM:SS Ana RESOLVED #3: <note>. */
export function formatResolveLine(update: ResolveUpdate): string {
  const line = resolveLine(update);
  return [line.seq, line.time, line.handle, line.label, `${line.target}:`, line.note].join(' ');
}

/** Line model for an Assign_Update: #10 HH:MM:SS Maria ASSIGNED #3 to Ben. */
export interface AssignLine {
  readonly seq: string;
  /** The author of the Update, the Manager. */
  readonly manager: string;
  readonly time: string;
  readonly iso: string;
  readonly label: string;
  readonly target: string;
  readonly assignee: string;
}

/** Build the line model for an Assign_Update. Pure. */
export function assignLine(update: AssignUpdate): AssignLine {
  return {
    seq: `#${update.seq}`,
    manager: update.author,
    time: formatLocalTime(update.at),
    iso: update.at,
    label: ASSIGNED_LABEL,
    target: `#${update.target}`,
    assignee: update.assignee,
  };
}

/** Plain-text form of an assign line: #10 HH:MM:SS Maria ASSIGNED #3 to Ben. */
export function formatAssignLine(update: AssignUpdate): string {
  const line = assignLine(update);
  return [line.seq, line.time, line.manager, line.label, line.target, 'to', line.assignee].join(' ');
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
  appendSpan(doc, row, 'handle', line.handle);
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
  appendSpan(doc, row, 'handle', line.handle);
  appendSpan(doc, row, 'action', line.label);
  appendSpan(doc, row, 'target', `${line.target}:`);
  const note = doc.createElement('span');
  note.className = 'note';
  note.textContent = line.note;
  row.appendChild(note);
  return row;
}

/**
 * Build a DOM element for an assign line: `<manager> ASSIGNED #<id> to <assignee>` with the
 * Sequence_Number and time. `textContent` only, so Handles render as literal text.
 */
export function renderAssignLine(doc: ElementFactory, update: AssignUpdate): HTMLElement {
  const line = assignLine(update);
  const row = doc.createElement('div');
  appendSpan(doc, row, 'seq', line.seq);
  appendSpan(doc, row, 'at', line.time, line.iso);
  appendSpan(doc, row, 'handle', line.manager);
  appendSpan(doc, row, 'action', line.label);
  appendSpan(doc, row, 'target', line.target);
  appendSpan(doc, row, 'action', 'to');
  const assignee = doc.createElement('span');
  assignee.className = 'assignee';
  assignee.textContent = line.assignee;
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
const STATE_ORDER: Record<TaskState, number> = { open: 0, claimed: 1, resolved: 2 };

/**
 * Orders Task views for the task list: OPEN, then CLAIMED, then RESOLVED, and by ascending
 * Task_Id within a state (Requirement 17.11). Pure; returns a new array.
 */
export function sortTasks(views: readonly TaskView[]): TaskView[] {
  return [...views].sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.taskId - b.taskId);
}

/**
 * The Summary_Line over the task list (Requirement 17.12):
 * `<n> total · <a> OPEN · <b> CLAIMED · <c> RESOLVED`.
 */
export function summaryLine(views: readonly TaskView[]): string {
  let open = 0;
  let claimed = 0;
  let resolved = 0;
  for (const view of views) {
    if (view.state === 'open') open += 1;
    else if (view.state === 'claimed') claimed += 1;
    else resolved += 1;
  }
  return `${views.length} total${META_SEPARATOR}${open} OPEN${META_SEPARATOR}${claimed} CLAIMED${META_SEPARATOR}${resolved} RESOLVED`;
}

/**
 * Builds the ASSIGN row of one Task: the text `ASSIGN #<id> TO`, an Assignee field and an ASSIGN
 * control (Requirements 26.4, 26.9). Only `textContent` and attributes are set, so no
 * server-supplied text is parsed as markup. The caller adds the listeners.
 */
export function renderAssignRow(doc: Document, view: TaskView): HTMLFormElement {
  const form = doc.createElement('form');
  form.className = 'assign-form';
  form.autocomplete = 'off';
  const label = doc.createElement('label');
  label.textContent = `ASSIGN #${view.taskId} TO`;
  const field = doc.createElement('input');
  field.type = 'text';
  field.className = 'assignee-field';
  field.id = `assignee-${view.taskId}`;
  field.autocomplete = 'off';
  label.htmlFor = field.id;
  const button = doc.createElement('button');
  button.type = 'submit';
  button.className = 'assign-button';
  button.textContent = 'ASSIGN';
  button.setAttribute('aria-label', `ASSIGN task #${view.taskId}`);
  form.append(label, field, button);
  return form;
}
