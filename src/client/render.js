/** Marker shown on a Task line. */
export const TASK_MARKER = '[TASK]';
const pad2 = (n) => String(n).padStart(2, '0');
/**
 * Formats an ISO timestamp as the viewer's local time of day, `HH:MM:SS` (24-hour,
 * zero-padded). Uses the Date's local getters, so it follows whatever time zone the
 * runtime has. Returns the input unchanged when it is not a parseable date.
 */
export function formatLocalTime(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime()))
        return iso;
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}
/**
 * Build the line model for a Post_Update. Pure; no DOM or browser globals.
 * `state` is the current Task_State of a Task post (Requirement 17.1); it defaults to `open`,
 * the state of a Task with no accepted claim.
 */
export function postLine(update, state = 'open') {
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
export function formatPostLine(update, state = 'open') {
    const line = postLine(update, state);
    const parts = [line.seq, line.time, `${line.handle}:`];
    if (line.marker !== null)
        parts.push(line.marker);
    if (line.state !== null)
        parts.push(line.state);
    parts.push(line.text);
    return parts.join(' ');
}
/**
 * Build a DOM element for a post line. Uses `createElement` and `textContent` only,
 * never `innerHTML`, so Handle and text render as literal text (XSS-safe).
 * `doc` is injected; no browser global is read at import or call time.
 */
export function renderPostLine(doc, update, state = 'open') {
    const line = postLine(update, state);
    const row = doc.createElement('div');
    const addSpan = (className, content, tooltip) => {
        const span = doc.createElement('span');
        span.className = className;
        span.textContent = content;
        if (tooltip !== undefined)
            span.setAttribute('title', tooltip);
        row.appendChild(span);
        row.appendChild(textSeparator(doc));
    };
    addSpan('seq', line.seq);
    addSpan('at', line.time, line.iso);
    addSpan('handle', `${line.handle}:`);
    if (line.marker !== null)
        addSpan('task-marker', line.marker);
    if (line.state !== null)
        addSpan('task-state', line.state);
    const text = doc.createElement('span');
    text.className = 'text';
    text.textContent = line.text;
    row.appendChild(text);
    return row;
}
function textSeparator(doc) {
    const sep = doc.createElement('span');
    sep.textContent = ' ';
    return sep;
}
export const CLAIM_LABEL = 'CLAIM';
export const RESOLVE_LABEL = 'RESOLVE';
/** Build the line model for a Claim_Update. Pure. */
export function claimLine(update) {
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
export function resolveLine(update) {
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
export function taskRow(view) {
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
export function formatClaimLine(update) {
    const line = claimLine(update);
    return [line.seq, line.time, `${line.handle}:`, line.label, line.target].join(' ');
}
/** Plain-text form of a resolve line: #9 HH:MM:SS Ana: RESOLVE #3 <note>. */
export function formatResolveLine(update) {
    const line = resolveLine(update);
    return [line.seq, line.time, `${line.handle}:`, line.label, line.target, line.note].join(' ');
}
/** Plain-text form of a task row: #3 open Ben: <text> | owner: Ana | note: <note>. */
export function formatTaskRow(view) {
    const row = taskRow(view);
    const parts = [row.id, row.state, `${row.author}:`, row.text];
    if (row.owner !== null)
        parts.push(`owner: ${row.owner}`);
    if (row.note !== null)
        parts.push(`note: ${row.note}`);
    return parts.join(' ');
}
/** Appends `<span class=className>content</span>` and a separating space to `row`. */
function appendSpan(doc, row, className, content, tooltip) {
    const span = doc.createElement('span');
    span.className = className;
    span.textContent = content;
    if (tooltip !== undefined)
        span.setAttribute('title', tooltip);
    row.appendChild(span);
    row.appendChild(textSeparator(doc));
}
/** Build a DOM element for a claim line. `textContent` only, so Handles render as literal text. */
export function renderClaimLine(doc, update) {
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
export function renderResolveLine(doc, update) {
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
 * Build a DOM element for a task-list row: Task_Id, text, posting Handle, Task_State, and the
 * Owner and Closing_Note when present. Controls are added by the caller. `textContent` only.
 */
export function renderTaskRow(doc, view) {
    const row = taskRow(view);
    const el = doc.createElement('div');
    el.className = 'task-row';
    appendSpan(doc, el, 'seq', row.id);
    appendSpan(doc, el, 'task-state', row.state);
    appendSpan(doc, el, 'handle', `${row.author}:`);
    const text = doc.createElement('span');
    text.className = 'text';
    text.textContent = row.text;
    el.appendChild(text);
    if (row.owner !== null) {
        el.appendChild(textSeparator(doc));
        const owner = doc.createElement('span');
        owner.className = 'owner';
        owner.textContent = `owner: ${row.owner}`;
        el.appendChild(owner);
    }
    if (row.note !== null) {
        el.appendChild(textSeparator(doc));
        const note = doc.createElement('span');
        note.className = 'note';
        note.textContent = `note: ${row.note}`;
        el.appendChild(note);
    }
    return el;
}
