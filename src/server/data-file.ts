import type { Update, ValidationResult } from '../shared/types.js';
import { validateHandle, validateText } from '../shared/validation.js';

/**
 * Serializes one Update as one Data_File Entry: a single-line JSON object
 * followed by exactly one "\n" (Requirements 6.1 to 6.4, 6.10).
 *
 * Only the fields defined for the Update's Kind are written, in a fixed order,
 * so extra properties on the input never reach the file.
 */
export function serializeEntry(update: Update): string {
  let entry: Record<string, unknown>;
  switch (update.kind) {
    case 'post':
      entry = {
        seq: update.seq,
        kind: update.kind,
        author: update.author,
        text: update.text,
        task: update.task,
        at: update.at,
      };
      break;
    case 'claim':
      entry = {
        seq: update.seq,
        kind: update.kind,
        author: update.author,
        target: update.target,
        at: update.at,
      };
      break;
    case 'resolve':
      entry = {
        seq: update.seq,
        kind: update.kind,
        author: update.author,
        target: update.target,
        note: update.note,
        at: update.at,
      };
      break;
  }
  // JSON.stringify escapes "\n" and "\r" but writes U+2028 and U+2029 raw.
  // Escape them so no line-separator character appears inside the Entry.
  const line = JSON.stringify(entry).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return line + '\n';
}

const POST_FIELDS = ['at', 'author', 'kind', 'seq', 'task', 'text'];
const CLAIM_FIELDS = ['at', 'author', 'kind', 'seq', 'target'];
const RESOLVE_FIELDS = ['at', 'author', 'kind', 'note', 'seq', 'target'];

const CLOSING_NOTE_MAX_CODE_POINTS = 280;

/** `YYYY-MM-DDTHH:mm:ss` with optional fraction, always UTC (`Z`). */
const ISO_UTC_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?Z$/;

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isUtcTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  const match = ISO_UTC_TIMESTAMP.exec(value);
  if (match === null) {
    return false;
  }
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  // Day 0 of the next month is the last day of this month. Date rolls invalid
  // days over silently, so the calendar check is done explicitly.
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return (
    month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth && hour <= 23 && minute <= 59 && second <= 59
  );
}

function sameFieldSet(record: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(record).sort();
  return actual.length === expected.length && actual.every((name, index) => name === expected[index]);
}

/**
 * Parses and validates one Data_File line (without its terminating newline)
 * into an Update (Requirements 5.15, 6.5, 6.6).
 *
 * The field set must match the Kind exactly, with no missing and no extra
 * fields. A stored `author`, `text` and `note` must already be in the form the
 * validators produce (trimmed, and for a Handle whitespace-collapsed), because
 * the serializer writes validated values. Accepting only that form guarantees
 * `parseEntry(serializeEntry(x)) == x` and that a hand-edited file cannot
 * introduce a value the server would never have written.
 *
 * On failure the error states the reason. A JSON syntax error is reported as
 * `invalid JSON: ...`; every other reason is a schema violation.
 */
export function parseEntry(line: string): ValidationResult<Update> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `invalid JSON: ${detail}` };
  }
  return validateEntryValue(parsed);
}

/**
 * Entry schema validation for an already parsed JSON value. Separated from
 * `parseEntry` so a caller can tell a JSON syntax error from a schema
 * violation without matching on the error text.
 */
function validateEntryValue(parsed: unknown): ValidationResult<Update> {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: 'Entry must be a JSON object' };
  }
  const record = parsed as Record<string, unknown>;

  const kind = record['kind'];
  let expectedFields: readonly string[];
  switch (kind) {
    case 'post':
      expectedFields = POST_FIELDS;
      break;
    case 'claim':
      expectedFields = CLAIM_FIELDS;
      break;
    case 'resolve':
      expectedFields = RESOLVE_FIELDS;
      break;
    default:
      return { ok: false, error: 'field "kind" must be one of "post", "claim" or "resolve"' };
  }
  if (!sameFieldSet(record, expectedFields)) {
    return {
      ok: false,
      error: `a "${kind}" Entry must have exactly the fields ${expectedFields.join(', ')}; found ${Object.keys(record)
        .sort()
        .join(', ')}`,
    };
  }

  const seq = record['seq'];
  if (!isPositiveInteger(seq)) {
    return { ok: false, error: 'field "seq" must be a positive integer' };
  }
  const at = record['at'];
  if (!isUtcTimestamp(at)) {
    return { ok: false, error: 'field "at" must be an ISO 8601 UTC timestamp such as 2025-01-31T12:00:00.000Z' };
  }
  const author = record['author'];
  const handle = validateHandle(author);
  if (!handle.ok) {
    return { ok: false, error: `field "author": ${handle.error}` };
  }
  if (handle.value !== author) {
    return { ok: false, error: 'field "author" must be trimmed with each whitespace run collapsed to one space' };
  }

  switch (kind) {
    case 'post': {
      const text = record['text'];
      const validText = validateText(text);
      if (!validText.ok) {
        return { ok: false, error: `field "text": ${validText.error}` };
      }
      if (validText.value !== text) {
        return { ok: false, error: 'field "text" must not have leading or trailing whitespace' };
      }
      const task = record['task'];
      if (typeof task !== 'boolean') {
        return { ok: false, error: 'field "task" must be true or false' };
      }
      return { ok: true, value: { seq, kind, author: handle.value, text: validText.value, task, at } };
    }
    case 'claim': {
      const target = record['target'];
      if (!isPositiveInteger(target)) {
        return { ok: false, error: 'field "target" must be a positive integer' };
      }
      return { ok: true, value: { seq, kind, author: handle.value, target, at } };
    }
    default: {
      const target = record['target'];
      if (!isPositiveInteger(target)) {
        return { ok: false, error: 'field "target" must be a positive integer' };
      }
      const note = record['note'];
      const noteError = checkClosingNote(note);
      if (noteError !== undefined) {
        return { ok: false, error: `field "note": ${noteError}` };
      }
      return { ok: true, value: { seq, kind: 'resolve', author: handle.value, target, note: note as string, at } };
    }
  }
}

/**
 * Closing_Note rule (1 to 280 code points, already trimmed). Task 18.1 adds
 * `validateClosingNote` to the shared validators; until then the stored note is
 * checked here.
 */
function checkClosingNote(note: unknown): string | undefined {
  const rules = `Closing_Note must be 1 to ${CLOSING_NOTE_MAX_CODE_POINTS} characters after trimming`;
  if (typeof note !== 'string') {
    return `${rules} (note must be a string)`;
  }
  if (note.trim() !== note) {
    return `${rules} (must not have leading or trailing whitespace)`;
  }
  let length = 0;
  for (const _ of note) {
    length += 1;
  }
  if (length === 0) {
    return `${rules} (note is empty)`;
  }
  if (length > CLOSING_NOTE_MAX_CODE_POINTS) {
    return `${rules} (note is ${length} characters)`;
  }
  return undefined;
}

/**
 * An Incomplete_Tail: the final line of the Data_File when it lacks a
 * terminating newline or is not JSON text (Requirements 5.9, 6.7).
 */
export interface IncompleteTail {
  /** 1-based number of the final line. */
  lineNumber: number;
  /**
   * UTF-8 byte length of everything after the last complete Entry, including
   * the terminating newline when the line has one. These are exactly the bytes
   * that startup removes.
   */
  byteLength: number;
}

export type ParseDataFileResult =
  | { entries: Update[]; incompleteTail?: IncompleteTail }
  | { malformed: { lineNumber: number; reason: string } };

/**
 * Parses the whole Data_File text into Updates in file order (Requirements 6.5
 * to 6.7).
 *
 * - Every line before the final one, and a final line that ends in a newline
 *   and is valid JSON, must be a valid Entry whose `seq` continues the series
 *   1, 2, 3, ... Otherwise the result is `malformed` with the 1-based line
 *   number and the reason (Requirements 5.13, 5.15, 6.6). The first bad line
 *   wins.
 * - A final line that lacks a terminating newline, or that is not JSON text,
 *   is reported as `incompleteTail` apart from the complete Entries
 *   (Requirements 5.9, 6.7).
 *
 * The Claim and Resolve replay rules are not applied here (added in task 19.1).
 * Empty text yields no entries and no tail.
 */
export function parseDataFile(text: string): ParseDataFileResult {
  if (text === '') {
    return { entries: [] };
  }
  const lines = text.split('\n');
  // Text that ends in "\n" splits into a trailing empty string that is not a line.
  const finalHasNewline = lines[lines.length - 1] === '';
  if (finalHasNewline) {
    lines.pop();
  }

  const entries: Update[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] as string;
    const lineNumber = index + 1;
    const isFinal = index === lines.length - 1;

    if (isFinal && !finalHasNewline) {
      return { entries, incompleteTail: { lineNumber, byteLength: Buffer.byteLength(line, 'utf8') } };
    }

    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch (error) {
      if (isFinal) {
        // Terminated by a newline but not JSON text: the residue of an unfinished write.
        return { entries, incompleteTail: { lineNumber, byteLength: Buffer.byteLength(line, 'utf8') + 1 } };
      }
      const detail = error instanceof Error ? error.message : String(error);
      return { malformed: { lineNumber, reason: `invalid JSON: ${detail}` } };
    }

    const entry = validateEntryValue(json);
    if (!entry.ok) {
      return { malformed: { lineNumber, reason: entry.error } };
    }
    const expectedSeq = entries.length + 1;
    if (entry.value.seq !== expectedSeq) {
      return {
        malformed: {
          lineNumber,
          reason: `field "seq" must continue the series 1, 2, 3, ...; expected ${expectedSeq} but found ${entry.value.seq}`,
        },
      };
    }
    entries.push(entry.value);
  }
  return { entries };
}
