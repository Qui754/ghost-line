import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import type { PostAction } from "../server/append-queue.js";
import { createCore } from "../server/core.js";
import type { Core } from "../server/core.js";
import { serializeEntry } from "../server/data-file.js";
import type { Update } from "../shared/types.js";
import { deriveTaskView } from "../shared/tasks.js";
import type { ManagerConfig } from "../server/manager.js";
import { assignScriptArb, managerArb, runScript, scriptArb, someManagerArb, taskSnapshot } from "./support/actions.js";

const word = fc
  .array(fc.constantFrom("a", "B", "7", "é", "日", "😀"), { minLength: 1, maxLength: 10 })
  .map((parts) => parts.join(""));

const validActionArb: fc.Arbitrary<PostAction> = fc
  .tuple(
    word,
    fc.array(word, { minLength: 1, maxLength: 4 }),
    fc.constantFrom<boolean | undefined>(true, false, undefined),
    fc.constantFrom<unknown>(undefined, 1, 99, -2, Number.NaN),
  )
  .map(([author, words, task, seq]) => {
    const action: PostAction = { kind: "post", author, text: words.join(" "), seq };
    if (task !== undefined) {
      action.task = task;
    }
    return action;
  });

const badNonString = fc.constantFrom<unknown>(undefined, null, 42, true, {}, ["a"]);

/** A post with one field replaced by an invalid value; the server must reject it. */
type Invalid = { field: "author" | "text" | "task"; value: unknown };
const invalidFieldArb: fc.Arbitrary<Invalid> = fc.oneof(
  badNonString.map((value): Invalid => ({ field: "author", value })),
  fc.constantFrom("", "   ", "\t\n").map((value): Invalid => ({ field: "author", value })),
  fc.integer({ min: 33, max: 60 }).map((n): Invalid => ({ field: "author", value: "a".repeat(n) })),
  badNonString.map((value): Invalid => ({ field: "text", value })),
  fc.constantFrom("", "  ", "\n\t ").map((value): Invalid => ({ field: "text", value })),
  fc.integer({ min: 501, max: 520 }).map((n): Invalid => ({ field: "text", value: "😀".repeat(n) })),
  fc.constantFrom<unknown>("yes", 1, 0, null, {}).map((value): Invalid => ({ field: "task", value })),
);

const invalidActionArb: fc.Arbitrary<PostAction> = fc.tuple(validActionArb, invalidFieldArb).map(([base, invalid]) => {
  const action: PostAction = { ...base };
  action[invalid.field] = invalid.value;
  return action;
});

/** One submission and whether the server must accept it. */
interface Submission {
  action: PostAction;
  valid: boolean;
}
const submissionArb: fc.Arbitrary<Submission> = fc.oneof(
  { weight: 3, arbitrary: validActionArb.map((action): Submission => ({ action, valid: true })) },
  { weight: 1, arbitrary: invalidActionArb.map((action): Submission => ({ action, valid: false })) },
);

/** Posts made between restarts. The server restarts before the first segment and after every segment. */
const segmentsArb = fc.array(fc.array(submissionArb, { maxLength: 5 }), { minLength: 1, maxLength: 4 });

/** Reads the Data_File as UTF-8. */
const readText = (path: string): Promise<string> => readFile(path, "utf8");

// Feature: ghost-line, Property 7: Restart Replay Determinism
// **Validates: Requirements 5.3, 5.4, 7.4**
test("Property 7: restarting on the same Data_File reproduces the Timeline and continues the series at N+1, across repeated restarts", async () => {
  await fc.assert(
    fc.asyncProperty(segmentsArb, validActionArb, async (segments, finalPost) => {
      const dir = await mkdtemp(join(tmpdir(), "ghost-line-restart-"));
      try {
        const path = join(dir, "ghost-line.jsonl");
        const warnings: string[] = [];
        let tick = 0;
        // Each Update gets a distinct `at`, so replay must also preserve timestamps.
        const now = (): Date => new Date(Date.UTC(2025, 0, 31, 12, 0, 0) + (tick += 1) * 1000);
        const start = (): Promise<Core> => createCore({ dataFilePath: path, warn: (m) => void warnings.push(m), now });

        const accepted: Update[] = [];
        let core: Core = await start();
        assert.deepStrictEqual(core.store.current(), []);
        assert.equal(core.store.nextSeq, 1);

        for (const segment of segments) {
          for (const submission of segment) {
            const result = await core.queue.enqueue(submission.action);
            assert.equal(result.ok, submission.valid, JSON.stringify(submission.action));
            if (result.ok) {
              accepted.push(result.update);
            }
          }
          const before: readonly Update[] = core.store.current();
          const nextSeqBefore: number = core.store.nextSeq;
          assert.deepStrictEqual(before, accepted);
          assert.equal(nextSeqBefore, accepted.length + 1);

          // Restart: rebuild the core from the same file.
          core = await start();
          assert.deepStrictEqual(core.store.current(), before, "the Timeline changed across a restart");
          assert.deepStrictEqual(core.store.current(), accepted);
          assert.equal(core.store.nextSeq, nextSeqBefore, "the next seq must be N + 1 after a restart");
        }

        // The next accepted post after the last restart continues the series.
        const nextSeq = accepted.length + 1;
        const result = await core.queue.enqueue(finalPost);
        assert.ok(result.ok, "a valid post after a restart is accepted");
        assert.equal(result.update.seq, nextSeq);
        accepted.push(result.update);

        // One more restart still shows everything accepted so far, and the file holds exactly those Entries.
        core = await start();
        assert.deepStrictEqual(core.store.current(), accepted);
        assert.equal(core.store.nextSeq, accepted.length + 1);
        assert.equal(await readText(path), accepted.map((update) => serializeEntry(update)).join(""));
        assert.deepStrictEqual(warnings, [], "a clean file must not produce startup warnings");
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }),
    { numRuns: 100 },
  );
});

// Feature: ghost-line, Property 7: Restart Replay Determinism
// **Validates: Requirements 5.3, 5.4, 7.4**
test("Property 7: restart replay keeps the Timeline and assigns N+1 (fixed example)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ghost-line-restart-"));
  try {
    const path = join(dir, "nested", "ghost-line.jsonl");
    const first = await createCore({ dataFilePath: path });
    assert.equal(first.store.nextSeq, 1);
    const a = await first.queue.enqueue({ kind: "post", author: "Ana", text: "one", task: true });
    const rejected = await first.queue.enqueue({ kind: "post", author: "", text: "bad" });
    const b = await first.queue.enqueue({ kind: "post", author: "Ben", text: "two" });
    assert.ok(a.ok && b.ok && !rejected.ok);

    const second = await createCore({ dataFilePath: path });
    assert.deepStrictEqual(second.store.current(), [a.update, b.update]);
    assert.equal(second.store.nextSeq, 3);
    const c = await second.queue.enqueue({ kind: "post", author: "Ana", text: "three", seq: 1 });
    assert.ok(c.ok);
    assert.equal(c.update.seq, 3);

    const third = await createCore({ dataFilePath: path });
    assert.deepStrictEqual(third.store.current(), [a.update, b.update, c.update]);
    assert.equal(third.store.nextSeq, 4);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// Feature: ghost-line, Property 7: Restart Replay Determinism
// **Validates: Requirements 15.4, 19.7, 20.1**
test("Property 7: restarts with claims and resolves reproduce the Timeline and the Task_State, Owner and Closing_Note of every Task", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(scriptArb(10), { minLength: 1, maxLength: 4 }), async (segments) => {
      const dir = await mkdtemp(join(tmpdir(), "ghost-line-restart-tasks-"));
      try {
        const path = join(dir, "ghost-line.jsonl");
        const warnings: string[] = [];
        let tick = 0;
        const now = (): Date => new Date(Date.UTC(2025, 0, 31, 12, 0, 0) + (tick += 1) * 1000);
        const start = (): Promise<Core> => createCore({ dataFilePath: path, warn: (m) => void warnings.push(m), now });
        let core = await start();
        let accepted = 0;
        for (const segment of segments) {
          const outcomes = await runScript(core, segment);
          accepted += outcomes.filter((outcome) => outcome.result.ok).length;
          const timelineBefore = core.store.current();
          const tasksBefore = taskSnapshot(core.store);
          const nextSeqBefore = core.store.nextSeq;
          assert.equal(nextSeqBefore, accepted + 1);

          core = await start(); // restart on the same Data_File
          assert.deepStrictEqual(core.store.current(), timelineBefore, "the Timeline changed across a restart");
          assert.deepStrictEqual(taskSnapshot(core.store), tasksBefore, "a Task_State, Owner or Closing_Note changed across a restart");
          assert.equal(core.store.nextSeq, nextSeqBefore);
          // Each Task view also equals a fresh derivation from the replayed Timeline.
          for (const update of core.store.current()) {
            if (update.kind === "post" && update.task) {
              assert.deepStrictEqual(core.store.taskView(update.seq), deriveTaskView(core.store.current(), update.seq));
            }
          }
        }
        assert.deepStrictEqual(warnings, [], "a clean file must not produce startup warnings");
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }),
    { numRuns: 100 },
  );
});
// Feature: ghost-line, Property 7: Restart Replay Determinism
// **Validates: Requirements 15.4, 20.6, 24.6, 28.7**
test("Property 7: restarts with assigns reproduce the Timeline and the Task_State, Owner and Closing_Note of every Task, with the same Manager, no Manager or a different Manager", async () => {
  const seen = { assign: 0, same: 0, none: 0, other: 0 };
  const segmentArb = fc.record({
    script: assignScriptArb(10),
    /** The Manager of the server that starts after this segment. */
    next: fc.constantFrom<"same" | "none" | "other">("same", "none", "other"),
    other: someManagerArb,
  });
  await fc.assert(
    fc.asyncProperty(managerArb, fc.array(segmentArb, { minLength: 1, maxLength: 4 }), async (first, segments) => {
      const dir = await mkdtemp(join(tmpdir(), "ghost-line-restart-assign-"));
      try {
        const path = join(dir, "ghost-line.jsonl");
        const warnings: string[] = [];
        let tick = 0;
        const now = (): Date => new Date(Date.UTC(2025, 0, 31, 12, 0, 0) + (tick += 1) * 1000);
        const start = (manager: ManagerConfig | null): Promise<Core> =>
          createCore({ dataFilePath: path, warn: (m) => void warnings.push(m), now, manager });
        let manager = first;
        let core = await start(manager);
        let accepted = 0;
        for (const { script, next, other } of segments) {
          const outcomes = await runScript(core, script, manager);
          accepted += outcomes.filter((outcome) => outcome.result.ok).length;
          seen.assign += outcomes.filter((outcome) => outcome.result.ok && outcome.result.update.kind === "assign").length;
          const timelineBefore = core.store.current();
          const tasksBefore = taskSnapshot(core.store);
          const nextSeqBefore = core.store.nextSeq;
          assert.equal(nextSeqBefore, accepted + 1);

          // Restart on the same Data_File, with the same Manager, none, or a different one.
          manager = next === "same" ? manager : next === "none" ? null : other;
          seen[next] += 1;
          core = await start(manager);
          assert.equal(core.manager, manager);
          assert.deepStrictEqual(core.store.current(), timelineBefore, "the Timeline changed across a restart");
          assert.deepStrictEqual(taskSnapshot(core.store), tasksBefore, "a Task_State, Owner or Closing_Note changed across a restart");
          assert.equal(core.store.nextSeq, nextSeqBefore);
          for (const update of core.store.current()) {
            if (update.kind === "post" && update.task) {
              assert.deepStrictEqual(core.store.taskView(update.seq), deriveTaskView(core.store.current(), update.seq));
            }
          }
        }
        assert.deepStrictEqual(warnings, [], "a clean file must not produce startup warnings");
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }),
    { numRuns: 100 },
  );
  assert.ok(seen.assign > 0 && seen.same > 0 && seen.none > 0 && seen.other > 0, `the generator must cover every restart: ${JSON.stringify(seen)}`);
});
