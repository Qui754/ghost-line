import type { ClaimUpdate, PostUpdate, ResolveUpdate } from '../shared/types.js';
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
export declare const TASK_MARKER = "[TASK]";
/**
 * Formats an ISO timestamp as the viewer's local time of day, `HH:MM:SS` (24-hour,
 * zero-padded). Uses the Date's local getters, so it follows whatever time zone the
 * runtime has. Returns the input unchanged when it is not a parseable date.
 */
export declare function formatLocalTime(iso: string): string;
/**
 * Build the line model for a Post_Update. Pure; no DOM or browser globals.
 * `state` is the current Task_State of a Task post (Requirement 17.1); it defaults to `open`,
 * the state of a Task with no accepted claim.
 */
export declare function postLine(update: PostUpdate, state?: TaskState): PostLine;
/** Plain-text form of a post line: `#7 HH:MM:SS <handle>: [TASK] open <text>`. */
export declare function formatPostLine(update: PostUpdate, state?: TaskState): string;
/** Minimal slice of `Document` the DOM wrapper needs, so it can be injected in tests. */
export interface ElementFactory {
    createElement(tag: 'div' | 'span'): HTMLElement;
}
/**
 * Build a DOM element for a post line. Uses `createElement` and `textContent` only,
 * never `innerHTML`, so Handle and text render as literal text (XSS-safe).
 * `doc` is injected; no browser global is read at import or call time.
 */
export declare function renderPostLine(doc: ElementFactory, update: PostUpdate, state?: TaskState): HTMLElement;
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
export declare const CLAIM_LABEL = "CLAIM";
export declare const RESOLVE_LABEL = "RESOLVE";
/** Build the line model for a Claim_Update. Pure. */
export declare function claimLine(update: ClaimUpdate): ClaimLine;
/** Build the line model for a Resolve_Update. Pure. */
export declare function resolveLine(update: ResolveUpdate): ResolveLine;
/** Build the row model for a TaskView. Pure. */
export declare function taskRow(view: TaskView): TaskRow;
/** Plain-text form of a claim line: #8 HH:MM:SS Ana: CLAIM #3. */
export declare function formatClaimLine(update: ClaimUpdate): string;
/** Plain-text form of a resolve line: #9 HH:MM:SS Ana: RESOLVE #3 <note>. */
export declare function formatResolveLine(update: ResolveUpdate): string;
/** Plain-text form of a task row: #3 open Ben: <text> | owner: Ana | note: <note>. */
export declare function formatTaskRow(view: TaskView): string;
/** Build a DOM element for a claim line. `textContent` only, so Handles render as literal text. */
export declare function renderClaimLine(doc: ElementFactory, update: ClaimUpdate): HTMLElement;
/** Build a DOM element for a resolve line, with the Closing_Note. `textContent` only. */
export declare function renderResolveLine(doc: ElementFactory, update: ResolveUpdate): HTMLElement;
/**
 * Build a DOM element for a task-list row: Task_Id, text, posting Handle, Task_State, and the
 * Owner and Closing_Note when present. Controls are added by the caller. `textContent` only.
 */
export declare function renderTaskRow(doc: ElementFactory, view: TaskView): HTMLElement;
