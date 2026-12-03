import type { ValidationResult } from './types.js';

export const HANDLE_MAX_CODE_POINTS = 32;
export const TEXT_MAX_CODE_POINTS = 500;
export const CLOSING_NOTE_MAX_CODE_POINTS = 280;

const HANDLE_RULES_TEXT =
  `must be 1 to ${HANDLE_MAX_CODE_POINTS} characters after trimming and must not contain control characters`;
const TEXT_RULES = `Update text must be 1 to ${TEXT_MAX_CODE_POINTS} characters after trimming`;
const CLOSING_NOTE_RULES = `Closing_Note must be 1 to ${CLOSING_NOTE_MAX_CODE_POINTS} characters after trimming`;
const TASK_FLAG_RULES = 'Task flag must be true or false';

const CONTROL_CHARACTER = /\p{Cc}/u;

/** Replace each run of whitespace with one space. Shared by validateHandle and handleKey. */
function collapseWhitespace(value: string): string {
  return value.replace(/\s+/gu, ' ');
}

/** Length in Unicode code points (not UTF-16 code units). */
function codePointLength(value: string): number {
  let count = 0;
  for (const _ of value) {
    count += 1;
  }
  return count;
}

/**
 * Validate a Handle. The stored value is trimmed, has each whitespace run
 * collapsed to one space, and keeps the typed letter case. Control characters
 * are rejected before collapsing so that a tab or newline inside the Handle is
 * not silently turned into a space.
 *
 * `field` names the validated value in error messages ('Handle', 'Assignee' or
 * 'GHOST_LINE_MANAGER'); the Handle rules are stated either way.
 */
export function validateHandle(raw: unknown, field = 'Handle'): ValidationResult<string> {
  const rules = `${field} ${HANDLE_RULES_TEXT}`;
  if (typeof raw !== 'string') {
    return { ok: false, error: `${rules} (${field} must be a string)` };
  }
  const trimmed = raw.trim();
  if (CONTROL_CHARACTER.test(trimmed)) {
    return { ok: false, error: `${rules} (contains a control character)` };
  }
  const collapsed = collapseWhitespace(trimmed);
  const length = codePointLength(collapsed);
  if (length === 0) {
    return { ok: false, error: `${rules} (${field} is empty)` };
  }
  if (length > HANDLE_MAX_CODE_POINTS) {
    return { ok: false, error: `${rules} (${field} is ${length} characters)` };
  }
  return { ok: true, value: collapsed };
}

/**
 * Comparison form of a Handle: trimmed, whitespace runs collapsed, Unicode NFC,
 * lower-cased. Two Handles denote the same person when their keys are equal.
 * A final NFC pass keeps the result idempotent for the rare characters whose
 * lower-case mapping is not NFC-stable.
 */
export function handleKey(handle: string): string {
  return collapseWhitespace(handle.trim()).normalize('NFC').toLowerCase().normalize('NFC');
}

/** Validate update text: trimmed, 1 to 500 code points. Inner whitespace is kept. */
export function validateText(raw: unknown): ValidationResult<string> {
  if (typeof raw !== 'string') {
    return { ok: false, error: `${TEXT_RULES} (text must be a string)` };
  }
  const trimmed = raw.trim();
  const length = codePointLength(trimmed);
  if (length === 0) {
    return { ok: false, error: `${TEXT_RULES} (text is empty)` };
  }
  if (length > TEXT_MAX_CODE_POINTS) {
    return { ok: false, error: `${TEXT_RULES} (text is ${length} characters)` };
  }
  return { ok: true, value: trimmed };
}

/** Validate a Closing_Note: trimmed, 1 to 280 code points. Inner whitespace is kept. */
export function validateClosingNote(raw: unknown): ValidationResult<string> {
  if (typeof raw !== 'string') {
    return { ok: false, error: `${CLOSING_NOTE_RULES} (note must be a string)` };
  }
  const trimmed = raw.trim();
  const length = codePointLength(trimmed);
  if (length === 0) {
    return { ok: false, error: `${CLOSING_NOTE_RULES} (note is empty)` };
  }
  if (length > CLOSING_NOTE_MAX_CODE_POINTS) {
    return { ok: false, error: `${CLOSING_NOTE_RULES} (note is ${length} characters)` };
  }
  return { ok: true, value: trimmed };
}

/** Validate the Task flag: absent (undefined) means false; only booleans are accepted. */
export function validateTaskFlag(raw: unknown): ValidationResult<boolean> {
  if (raw === undefined) {
    return { ok: true, value: false };
  }
  if (typeof raw === 'boolean') {
    return { ok: true, value: raw };
  }
  return { ok: false, error: TASK_FLAG_RULES };
}
