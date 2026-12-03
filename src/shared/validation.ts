import type { ValidationResult } from './types.js';

export const HANDLE_MAX_CODE_POINTS = 32;
export const TEXT_MAX_CODE_POINTS = 500;

const HANDLE_RULES =
  `Handle must be 1 to ${HANDLE_MAX_CODE_POINTS} characters after trimming and must not contain control characters`;
const TEXT_RULES = `Update text must be 1 to ${TEXT_MAX_CODE_POINTS} characters after trimming`;
const TASK_FLAG_RULES = 'Task flag must be true or false';

const CONTROL_CHARACTER = /\p{Cc}/u;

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
 */
export function validateHandle(raw: unknown): ValidationResult<string> {
  if (typeof raw !== 'string') {
    return { ok: false, error: `${HANDLE_RULES} (Handle must be a string)` };
  }
  const trimmed = raw.trim();
  if (CONTROL_CHARACTER.test(trimmed)) {
    return { ok: false, error: `${HANDLE_RULES} (contains a control character)` };
  }
  const collapsed = trimmed.replace(/\s+/gu, ' ');
  const length = codePointLength(collapsed);
  if (length === 0) {
    return { ok: false, error: `${HANDLE_RULES} (Handle is empty)` };
  }
  if (length > HANDLE_MAX_CODE_POINTS) {
    return { ok: false, error: `${HANDLE_RULES} (Handle is ${length} characters)` };
  }
  return { ok: true, value: collapsed };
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
