import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { AppendQueue } from "../server/append-queue.js";
import type { PostAction } from "../server/append-queue.js";
import { serializeEntry } from "../server/data-file.js";
import { DataFileWriter, loadDataFile } from "../server/data-file-io.js";
import type { EntryWriter } from "../server/data-file-io.js";
import { TimelineStore } from "../server/timeline-store.js";
import type { Update } from "../shared/types.js";

const word = fc
  .array(fc.constantFrom("a", "B", "7", "é", "日", "😀"), { minLength: 1, maxLength: 10 })
  .map((parts) => parts.join(""));

/** A valid post as a client would send it. */
const validActionArb: fc.Arbitrary<PostAction> = fc
  .tuple(word, fc.array(word, { minLength: 1, maxLength: 4 }), fc.constantFrom<boolean | undefined>(true, false, undefined))
  .map(([author, words, task]) => {
    const action: PostAction = { kind: "post", author, text: words.join(" ") };
    if (task !== undefined) {
      action.task = task;
    }
    return action;
  });

/** The valid prefix that makes the state non-trivial before the rejected attempt. */
const prefixArb = fc.array(validActionArb, { maxLength: 8 });

const badNonString = fc.constantFrom<unknown>(undefined, null, 42, true, {}, ["a"]);

/** One field of an otherwise valid post replaced by an invalid value. */
type Invalid = { field: "author" | "text" | "task"; value: unknown };
const invalidFieldArb: fc.Arbitrary<Invalid> = fc.oneof(
  badNonString.map((value): Invalid => ({ field: "author", value })),
  fc.constantFrom("", "   ", "\t\n").map((value): Invalid => ({ field: "author", value })),
  fc.integer({ min: 33, max: 60 }).map((n): Invalid => ({ field: "author", value: "a".repeat(n) })),
  fc.constantFrom("a\u0000b", "a\u0007", "x\u009fy").map((value): Invalid => ({ field: "author", value })),
  badNonString.map((value): Invalid => ({ field: "text", value })),
  fc.constantFrom("", "  ", "\n\t ").map((value): Invalid => ({ field: "text", value })),
  fc.integer({ min: 501, max: 560 }).map((n): Invalid => ({ field: "text", value: "😀".repeat(n) })),
  fc.constantFrom<unknown>("yes", "true", 1, 0, null, {}).map((value): Invalid => ({ field: "task", value })),
);

/** A post that fails validation, with a client-supplied seq of any shape that must change nothing. */
const invalidActionArb: fc.Arbitrary<PostAction> = fc
  .tuple(validActionArb, invalidFieldArb, fc.constantFrom<unknown>(undefined, 1, 7, 0, -3, 1e9, Number.NaN, "2"))
  .map(([base, invalid, seq]) => {
    const action: PostAction = { ...base, seq };
    action[invalid.field] = invalid.value;
    return action;
  });

/** How a simulated write failure shows up. */
type FailureMode = "throw" | "reject-error" | "reject-string" | "reject-late";
const failureModeArb = fc.constantFrom<FailureMode>("throw", "reject-error", "reject-string", "reject-late");

/** In-memory writer. It records serializeEntry output only for writes that succeed, and can be made to fail. */
class RecordingWriter implements EntryWriter {
  bytes = "";
  attempts: Update[] = [];
  failure: FailureMode | undefined;

  async append(update: Update): Promise<void> {
    this.attempts.push(update);
    switch (this.failure) {
      case undefined:
        this.bytes += serializeEntry(update);
        return;
      case "throw":
        throw new Error("disk full");
      case "reject-error":
        return Promise.reject(new Error("EIO"));
      case "reject-string":
        return Promise.reject("EIO");
      case "reject-late":
        await new Promise<void>((resolve) => setImmediate(resolve));
        throw new Error("EIO after delay");
    }
  }
}

/** Everything Property 3 says must not change. */
interface Snapshot {
  timeline: readonly Update[];
  bytes: string;
  nextSeq: number;
  accepted: number;
}

class Harness {
  readonly writer = new RecordingWriter();
  readonly store = new TimelineStore();
  readonly notified: Update[] = [];
  readonly queue = new AppendQueue({
    writer: this.writer,
    store: this.store,
    now: () => new Date("2025-01-31T12:00:00.000Z"),
    onAccepted: (update) => void this.notified.push(update),
  });

  snapshot(): Snapshot {
    return {
      timeline: this.store.current(),
      bytes: this.writer.bytes,
      nextSeq: this.store.nextSeq,
      accepted: this.notified.length,
    };
  }

  /** Accepts the prefix and checks it is stored as seq 1..N. */
  async acceptAll(prefix: readonly PostAction[]): Promise<void> {
    for (const action of prefix) {
      const result = await this.queue.enqueue(action);
      assert.ok(result.ok, "the prefix posts are valid");
    }
    assert.deepStrictEqual(
      this.store.current().map((update) => update.seq),
      prefix.map((_, index) => index + 1),
    );
  }

  /** A valid post must now be accepted with the expected next seq, one more Entry and one more call. */
  async assertNextPostAccepted(before: Snapshot, action: PostAction): Promise<void> {
    const result = await this.queue.enqueue(action);
    assert.ok(result.ok, "a valid post after a rejection is accepted");
    assert.equal(result.update.seq, before.nextSeq);
    assert.equal(this.store.nextSeq, before.nextSeq + 1);
    assert.deepStrictEqual(this.store.current(), [...before.timeline, result.update]);
    assert.equal(this.writer.bytes, before.bytes + serializeEntry(result.update));
    assert.equal(this.notified.length, before.accepted + 1);
    assert.deepStrictEqual(this.notified[this.notified.length - 1], result.update);
  }
}

function assertUnchanged(harness: Harness, before: Snapshot, context: string): void {
  const after = harness.snapshot();
  assert.deepStrictEqual(after.timeline, before.timeline, `Timeline changed: ${context}`);
  assert.equal(after.bytes, before.bytes, `written bytes changed: ${context}`);
  assert.equal(after.nextSeq, before.nextSeq, `next seq changed: ${context}`);
  assert.equal(after.accepted, before.accepted, `onAccepted was called: ${context}`);
}

// Feature: ghost-line, Property 3: Rejection Leaves State Unchanged
// **Validates: Requirements 1.8, 2.4**
test("Property 3: invalid posts leave the Timeline, written bytes, next seq and onAccepted count unchanged", async () => {
  await fc.assert(
    fc.asyncProperty(prefixArb, fc.array(invalidActionArb, { minLength: 1, maxLength: 6 }), validActionArb, async (prefix, invalids, next) => {
      const harness = new Harness();
      await harness.acceptAll(prefix);
      const before = harness.snapshot();
      const attemptsBefore = harness.writer.attempts.length;

      for (const action of invalids) {
        const result = await harness.queue.enqueue(action);
        assert.equal(result.ok, false, JSON.stringify(action));
        if (!result.ok) {
          assert.ok(result.error.length > 0, "a rejection carries a reason");
        }
        assertUnchanged(harness, before, JSON.stringify(action));
      }
      // Validation fails before any write is attempted.
      assert.equal(harness.writer.attempts.length, attemptsBefore);

      await harness.assertNextPostAccepted(before, next);
    }),
    { numRuns: 150 },
  );
});

// Feature: ghost-line, Property 3: Rejection Leaves State Unchanged
// **Validates: Requirements 2.4, 5.2**
test("Property 3: a simulated write failure leaves the Timeline, written bytes, next seq and onAccepted count unchanged", async () => {
  const quiet = mock.method(console, "error", () => {});
  try {
    await fc.assert(
      fc.asyncProperty(
        prefixArb,
        fc.array(fc.tuple(validActionArb, failureModeArb), { minLength: 1, maxLength: 4 }),
        fc.array(invalidActionArb, { maxLength: 2 }),
        validActionArb,
        async (prefix, failures, invalids, next) => {
          const harness = new Harness();
          await harness.acceptAll(prefix);
          const before = harness.snapshot();

          for (const [action, mode] of failures) {
            harness.writer.failure = mode;
            const attemptsBefore = harness.writer.attempts.length;
            const result = await harness.queue.enqueue(action);
            assert.equal(result.ok, false, `write failure (${mode}) must reject the post`);
            if (!result.ok) {
              assert.ok(result.error.length > 0, "a rejection carries a reason");
            }
            // The write was attempted, and with the seq the next accepted post will also use.
            assert.equal(harness.writer.attempts.length, attemptsBefore + 1);
            assert.equal(harness.writer.attempts[attemptsBefore]?.seq, before.nextSeq);
            assertUnchanged(harness, before, `write failure (${mode})`);

            // A validation rejection between failures changes nothing either.
            for (const invalid of invalids) {
              const rejected = await harness.queue.enqueue(invalid);
              assert.equal(rejected.ok, false);
              assertUnchanged(harness, before, `invalid post after write failure (${mode})`);
            }
          }

          // Once the writer recovers, the next post gets the seq the failed attempts did not consume.
          harness.writer.failure = undefined;
          await harness.assertNextPostAccepted(before, next);
        },
      ),
      { numRuns: 150 },
    );
  } finally {
    quiet.mock.restore();
  }
});

// Feature: ghost-line, Property 3: Rejection Leaves State Unchanged
// **Validates: Requirements 1.8, 2.4, 5.2**
test("Property 3: Data_File bytes on disk are identical before and after a rejected post or a failed write", async () => {
  const quiet = mock.method(console, "error", () => {});
  const dir = await mkdtemp(join(tmpdir(), "ghost-line-rejection-"));
  let runIndex = 0;
  try {
    // A real appender that always fails: the folder does not exist, or the path is a directory.
    const missingFolderPath = join(dir, "no-such-folder", "ghost-line.jsonl");
    const directoryPath = join(dir, "a-directory");
    await mkdir(directoryPath);
    const failingWriters: EntryWriter[] = [new DataFileWriter(missingFolderPath), new DataFileWriter(directoryPath)];

    await fc.assert(
      fc.asyncProperty(
        fc.array(validActionArb, { maxLength: 4 }),
        invalidActionArb,
        validActionArb,
        fc.constantFrom(0, 1),
        validActionArb,
        async (prefix, invalid, failedPost, failingWriterIndex, next) => {
          runIndex += 1;
          const path = join(dir, `run-${runIndex}.jsonl`);
          const real = new DataFileWriter(path);
          let failing = false;
          const store = new TimelineStore();
          let accepted = 0;
          const queue = new AppendQueue({
            writer: { append: (update) => (failing ? failingWriters[failingWriterIndex]! : real).append(update) },
            store,
            onAccepted: () => void (accepted += 1),
          });

          for (const action of prefix) {
            assert.ok((await queue.enqueue(action)).ok);
          }
          // Reading an absent file as empty covers a prefix of no posts, where nothing was written yet.
          const readBytes = (): Promise<Buffer> => readFile(path).catch(() => Buffer.alloc(0));
          const bytesBefore = await readBytes();
          const timelineBefore = store.current();
          const nextSeqBefore = store.nextSeq;
          assert.equal(bytesBefore.toString("utf8"), timelineBefore.map((update) => serializeEntry(update)).join(""));

          const rejected = await queue.enqueue(invalid);
          assert.equal(rejected.ok, false);
          failing = true;
          const failed = await queue.enqueue(failedPost);
          assert.equal(failed.ok, false);
          failing = false;

          assert.ok((await readBytes()).equals(bytesBefore), "Data_File bytes changed after a rejection");
          assert.deepStrictEqual(store.current(), timelineBefore);
          assert.equal(store.nextSeq, nextSeqBefore);
          assert.equal(accepted, prefix.length);

          const result = await queue.enqueue(next);
          assert.ok(result.ok);
          assert.equal(result.update.seq, nextSeqBefore);
          const bytesAfter = await readBytes();
          assert.equal(bytesAfter.toString("utf8"), bytesBefore.toString("utf8") + serializeEntry(result.update));
          // Reloading the file gives exactly the Timeline held in memory.
          const loaded = await loadDataFile(path);
          assert.deepStrictEqual(loaded.entries, store.current());
        },
      ),
      { numRuns: 100 },
    );
  } finally {
    quiet.mock.restore();
    await rm(dir, { recursive: true, force: true });
  }
});

// Feature: ghost-line, Property 3: Rejection Leaves State Unchanged
// **Validates: Requirements 1.8, 2.4, 5.2**
test("Property 3: a rejected post and a failed write change nothing (fixed example)", async () => {
  const quiet = mock.method(console, "error", () => {});
  try {
    const harness = new Harness();
    await harness.acceptAll([
      { kind: "post", author: "Ana", text: "one" },
      { kind: "post", author: "Ben", text: "two", task: true },
    ]);
    const before = harness.snapshot();
    assert.equal(before.nextSeq, 3);

    const tooLong = await harness.queue.enqueue({ kind: "post", author: "Ana", text: "x".repeat(501), seq: 3 });
    assert.equal(tooLong.ok, false);
    assertUnchanged(harness, before, "text over 500 code points");

    harness.writer.failure = "reject-error";
    const failed = await harness.queue.enqueue({ kind: "post", author: "Ana", text: "three" });
    assert.equal(failed.ok, false);
    assertUnchanged(harness, before, "write failure");

    harness.writer.failure = undefined;
    await harness.assertNextPostAccepted(before, { kind: "post", author: "Ana", text: "three" });
  } finally {
    quiet.mock.restore();
  }
});
