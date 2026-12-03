import { mkdir, open, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Update } from '../shared/types.js';
import { parseDataFile, serializeEntry } from './data-file.js';
import type { IncompleteTail } from './data-file.js';

/**
 * Thrown by `loadDataFile` when the Data_File contains a Malformed_Entry.
 * The server must not start; `main.ts` prints `lineNumber` and `reason` and
 * exits non-zero (Requirements 5.13, 5.14).
 */
export class StartupError extends Error {
  /** 1-based number of the Malformed_Entry line. */
  readonly lineNumber: number;
  /** Why the line is malformed. */
  readonly reason: string;

  constructor(lineNumber: number, reason: string) {
    super(`Data_File line ${lineNumber} is malformed: ${reason}`);
    this.name = 'StartupError';
    this.lineNumber = lineNumber;
    this.reason = reason;
  }
}

/** Receives startup warnings. `console.warn` satisfies this; tests can pass a collector. */
export type WarnLogger = (message: string) => void;

/** Result of a successful `loadDataFile`. */
export interface LoadedDataFile {
  /** Every complete, valid Entry in file order, with `seq` 1..N. */
  entries: Update[];
  /**
   * Set only when an Incomplete_Tail was found and removed from the file:
   * its 1-based line number and the number of bytes removed.
   */
  discardedTail?: IncompleteTail;
}

/** Default Data_File path, relative to the working directory (Requirement 5.6). */
export const DEFAULT_DATA_FILE_PATH = 'data/ghost-line.jsonl';

/**
 * Returns the Data_File path: the value of `GHOST_LINE_DATA_FILE` when it is
 * set to a non-empty string, otherwise `data/ghost-line.jsonl` (Requirement 5.6).
 */
export function resolveDataFilePath(
  env: Record<string, string | undefined> = process.env,
): string {
  const configured = env['GHOST_LINE_DATA_FILE'];
  return configured !== undefined && configured !== '' ? configured : DEFAULT_DATA_FILE_PATH;
}

/**
 * Loads the Data_File at startup. Creates the file and its parent folder when
 * missing, which yields an empty Timeline (Requirement 5.5). Otherwise reads
 * the file as UTF-8 and parses it with `parseDataFile` (Requirement 5.3).
 *
 * - All Entries valid: returns `{ entries }`; the file is not touched.
 * - Incomplete_Tail (Requirements 5.9 to 5.12): calls `warn` with a message
 *   naming the line number and byte count, truncates the file to the last
 *   complete newline boundary so no byte of any earlier Entry changes, and
 *   returns `{ entries, discardedTail }` with the preceding Entries. The byte
 *   count is the number of bytes removed.
 * - Malformed_Entry (Requirements 5.13, 5.14): throws a `StartupError`
 *   carrying the line number and reason. The file is not written.
 *
 * `warn` defaults to `console.warn`.
 */
export async function loadDataFile(
  path: string,
  warn: WarnLogger = (message) => console.warn(message),
): Promise<LoadedDataFile> {
  const bytes = await readOrCreate(path);
  const parsed = parseDataFile(bytes.toString('utf8'));
  if ('malformed' in parsed) {
    throw new StartupError(parsed.malformed.lineNumber, parsed.malformed.reason);
  }
  const { entries, incompleteTail } = parsed;
  if (incompleteTail === undefined) {
    return { entries };
  }

  // The complete Entries end right after the newline that closes line (lineNumber - 1).
  // Counting newlines in the raw bytes keeps the offset exact even if the tail is not valid UTF-8.
  const keepLength = offsetAfterNewlines(bytes, incompleteTail.lineNumber - 1);
  const removedBytes = bytes.length - keepLength;
  warn(
    `Data_File has an incomplete final line (line ${incompleteTail.lineNumber}, ${removedBytes} bytes); ` +
      `skipping it and truncating the file to ${keepLength} bytes`,
  );
  const handle = await open(path, 'r+');
  try {
    await handle.truncate(keepLength);
    await handle.sync();
  } finally {
    await handle.close();
  }
  return { entries, discardedTail: { lineNumber: incompleteTail.lineNumber, byteLength: removedBytes } };
}

/** Byte offset just after the `count`-th "\n" in `bytes` (0 when `count` is 0). */
function offsetAfterNewlines(bytes: Buffer, count: number): number {
  let offset = 0;
  for (let found = 0; found < count; found += 1) {
    const index = bytes.indexOf(0x0a, offset);
    if (index === -1) {
      throw new Error(`Data_File changed while loading: expected ${count} complete lines`);
    }
    offset = index + 1;
  }
  return offset;
}

/** Reads the file's bytes, creating the file and its parent folder first when missing. */
async function readOrCreate(path: string): Promise<Buffer> {
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
    await mkdir(dirname(path), { recursive: true });
    // 'wx' fails if the file appeared in the meantime, so an existing file is never overwritten.
    try {
      const handle = await open(path, 'wx');
      await handle.close();
    } catch (createError) {
      if ((createError as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw createError;
      }
    }
    bytes = await readFile(path);
  }
  return bytes;
}

/**
 * Anything that can durably persist one Update. The append queue depends on
 * this interface so tests can inject a writer that fails (Requirement 5.7).
 */
export interface EntryWriter {
  /** Resolves only after the Entry is flushed to disk; rejects on any failure. */
  append(update: Update): Promise<void>;
}

/**
 * Appends Entries to the Data_File. Each call opens the file in append mode,
 * writes the serialized Entry, and fsyncs before resolving, so a resolved
 * promise means the Entry has reached the disk (Requirements 5.1, 5.7).
 */
export class DataFileWriter implements EntryWriter {
  readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  async append(update: Update): Promise<void> {
    const data = serializeEntry(update);
    const handle = await open(this.path, 'a');
    try {
      await handle.appendFile(data, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
  }
}
