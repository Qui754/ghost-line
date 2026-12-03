import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { AppendQueue } from "../server/append-queue.js";
import type { PendingAction, PostAction } from "../server/append-queue.js";
import type { EntryWriter } from "../server/data-file-io.js";
import { TimelineStore } from "../server/timeline-store.js";
import { deriveTaskView } from "../shared/tasks.js";
import type { ActionResult, Update } from "../shared/types.js";
import { actionFor, assignScriptArb, runScript, runSubmitters, scriptArb, someManagerArb, submittersArb as mixedSubmittersArb } from "./support/actions.js";
import type { ActionTarget } from "./support/actions.js";
import { handleKey } from "../shared/validation.js";
import { memoryTarget } from "./support/memory.js";

/** One generated submission plus what the queue is expected to do with it. */
interface Submission {
  action: PostAction;
  /** True when every field is valid, so the queue must accept it. */
  valid: boolean;
  /** Stored author and text, set only for valid submissions. */
  expectedAuthor?: string;
  expectedText?: string;
  expectedTask?: boolean;
}

interface Submitter {
  /** True: await each action before sending the next. False: send all at once. */
  sequential: boolean;
  submissions: Submission[];
}

const pad = fc.constantFrom("", " ", "\t", "\n  ", "\u00a0");
const word = fc
  .array(fc.constantFrom("a", "B", "7", "é", "日", "😀"), { minLength: 1, maxLength: 12 })
  .map((parts) => parts.join(""));

/** Handle as typed, with the value the server must store (trimmed, runs collapsed). */
const validAuthorArb = fc
  .tuple(pad, word, fc.constantFrom(" ", "  ", "\u00a0", " \u2003 "), fc.option(word, { nil: undefined }), pad)
  .map(([left, first, gap, second, right]) => ({
    raw: `${left}${first}${second === undefined ? "" : gap + second}${right}`,
    stored: second === undefined ? first : `${first} ${second}`,
  }));

const validTextArb = fc
  .tuple(pad, fc.array(word, { minLength: 1, maxLength: 4 }), pad)
  .map(([left, words, right]) => {
    const core = words.join(" ");
    return { raw: `${left}${core}${right}`, stored: core };
  });

const taskArb = fc.constantFrom<boolean | undefined>(true, false, undefined);

/** A client-supplied seq of any shape; the server must ignore it. */
const suppliedSeqArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.constant(undefined),
  fc.integer({ min: 1, max: 40 }),
  fc.integer({ min: -5, max: 0 }),
  fc.constantFrom(Number.MAX_SAFE_INTEGER, 1e9, 2.5, Number.NaN, "7", "abc", null, true, {}, [3]),
);

const badNonString = fc.constantFrom<unknown>(undefined, null, 42, true, {}, ["a"]);

/** One field of an otherwise valid post replaced by an invalid value. */
type Invalid = { field: "author" | "text" | "task"; value: unknown };
const invalidArb: fc.Arbitrary<Invalid> = fc.oneof(
  badNonString.map((value): Invalid => ({ field: "author", value })),
  fc.constantFrom("", "   ", "\t\n").map((value): Invalid => ({ field: "author", value })),
  fc.integer({ min: 33, max: 60 }).map((n): Invalid => ({ field: "author", value: "a".repeat(n) })),
  fc.constantFrom("a\u0000b", "a\u0007", "x\u009fy").map((value): Invalid => ({ field: "author", value })),
  badNonString.map((value): Invalid => ({ field: "text", value })),
  fc.constantFrom("", "  ", "\n\t ").map((value): Invalid => ({ field: "text", value })),
  fc.integer({ min: 501, max: 560 }).map((n): Invalid => ({ field: "text", value: "😀".repeat(n) })),
  fc.constantFrom<unknown>("yes", "true", 1, 0, null, {}).map((value): Invalid => ({ field: "task", value })),
);

const submissionArb: fc.Arbitrary<Submission> = fc
  .tuple(validAuthorArb, validTextArb, taskArb, suppliedSeqArb, fc.option(invalidArb, { nil: undefined }))
  .map(([author, text, task, seq, invalid]) => {
    const action: PostAction = { kind: "post", author: author.raw, text: text.raw, seq };
    if (task !== undefined) {
      action.task = task;
    }
    if (invalid === undefined) {
      return {
        action,
        valid: true,
        expectedAuthor: author.stored,
        expectedText: text.stored,
        expectedTask: task ?? false,
      };
    }
    action[invalid.field] = invalid.value;
    return { action, valid: false };
  });

const submittersArb: fc.Arbitrary<Submitter[]> = fc.array(
  fc.record({
    sequential: fc.boolean(),
    submissions: fc.array(submissionArb, { maxLength: 8 }),
  }),
  { minLength: 1, maxLength: 6 },
);

/** Drives how many event-loop turns each yield point takes. */
const scheduleArb = fc.array(fc.integer({ min: 0, max: 4 }), { minLength: 1, maxLength: 60 });

/** Yield to the event loop `turns` times, alternating microtask and macrotask turns. */
async function yieldTurns(turns: number): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    if (i % 2 === 0) {
      await Promise.resolve();
    } else {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }
}

// Feature: ghost-line, Property 1: Sequence Number Integrity
// **Validates: Requirements 2.1, 2.2, 2.3, 2.5, 2.7, 5.8, 7.1**
test("Property 1: concurrent valid and invalid posts get exactly seq 1..N, rejections consume nothing, supplied seq is ignored", async () => {
  await fc.assert(
    fc.asyncProperty(submittersArb, scheduleArb, async (submitters, schedule) => {
      let cursor = 0;
      const nextDelay = (): number => schedule[cursor++ % schedule.length] ?? 0;

      // In-memory writer that records Entries after a random number of event-loop turns.
      const written: Update[] = [];
      let inFlight = 0;
      let maxInFlight = 0;
      const writer: EntryWriter = {
        async append(update) {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await yieldTurns(nextDelay());
          written.push(update);
          await yieldTurns(nextDelay());
          inFlight -= 1;
        },
      };

      const store = new TimelineStore();
      const notified: Update[] = [];
      const storeHeldAtNotify: boolean[] = [];
      const queue = new AppendQueue({
        writer,
        store,
        now: () => new Date("2025-01-31T12:00:00.000Z"),
        onAccepted: (update) => {
          notified.push(update);
          const timeline = store.current();
          storeHeldAtNotify.push(timeline[timeline.length - 1]?.seq === update.seq);
        },
      });

      const outcomes = await Promise.all(
        submitters.map(async (submitter) => {
          await yieldTurns(nextDelay());
          let results: ActionResult<Update>[];
          if (submitter.sequential) {
            results = [];
            for (const submission of submitter.submissions) {
              results.push(await queue.enqueue(submission.action));
              await yieldTurns(nextDelay());
            }
          } else {
            results = await Promise.all(submitter.submissions.map((submission) => queue.enqueue(submission.action)));
          }
          return { submitter, results };
        }),
      );

      const accepted: Update[] = [];
      for (const { submitter, results } of outcomes) {
        assert.equal(results.length, submitter.submissions.length);
        let previousSeq = 0;
        results.forEach((result, index) => {
          const submission = submitter.submissions[index]!;
          // Valid posts are accepted and invalid posts rejected (Requirement 2.4 side of Property 1).
          assert.equal(result.ok, submission.valid, JSON.stringify(submission.action));
          if (!result.ok) {
            return;
          }
          const update = result.update;
          assert.equal(update.kind, "post");
          if (update.kind === "post") {
            assert.equal(update.author, submission.expectedAuthor);
            assert.equal(update.text, submission.expectedText);
            assert.equal(update.task, submission.expectedTask);
          }
          // Within one submitter, arrival order is preserved.
          assert.ok(update.seq > previousSeq, "a submitter's own seqs must ascend");
          previousSeq = update.seq;
          accepted.push(update);
        });
      }

      const total = accepted.length;
      const expectedSeqs = Array.from({ length: total }, (_, index) => index + 1);
      const seqsOf = (updates: readonly Update[]): number[] => updates.map((update) => update.seq);

      // The assigned seq set is exactly 1..N: no duplicate, no gap, whatever seq was supplied.
      assert.deepStrictEqual(seqsOf(accepted).sort((a, b) => a - b), expectedSeqs);
      assert.equal(new Set(seqsOf(accepted)).size, total);

      // The Timeline, the writer's entries and the onAccepted calls agree, in ascending seq order.
      const timeline = store.current();
      assert.deepStrictEqual(seqsOf(timeline), expectedSeqs);
      assert.deepStrictEqual(seqsOf(written), expectedSeqs);
      assert.deepStrictEqual(seqsOf(notified), expectedSeqs);
      assert.deepStrictEqual(written, timeline);
      assert.deepStrictEqual(notified, timeline);
      const bySeq = new Map(accepted.map((update) => [update.seq, update]));
      for (const update of timeline) {
        assert.deepStrictEqual(update, bySeq.get(update.seq));
      }

      // Rejected posts consumed nothing: the next seq is N + 1, and nothing but accepted posts was written.
      assert.equal(store.nextSeq, total + 1);
      assert.equal(written.length, total);

      // Single-writer critical section: writes never overlapped, and each listener call saw the stored Update.
      assert.equal(maxInFlight, total === 0 ? 0 : 1);
      assert.ok(storeHeldAtNotify.every(Boolean), "the Timeline must hold an Update before onAccepted fires");
    }),
    { numRuns: 150 },
  );
});

// Feature: ghost-line, Property 1: Sequence Number Integrity
// **Validates: Requirements 2.1, 2.2, 2.7**
test("Property 1: a supplied seq is ignored (fixed example)", async () => {
  const written: Update[] = [];
  const store = new TimelineStore();
  const queue = new AppendQueue({ writer: { append: async (update) => void written.push(update) }, store });

  const first = await queue.enqueue({ kind: "post", author: "Ana", text: "one", seq: 99 });
  const rejected = await queue.enqueue({ kind: "post", author: "", text: "two", seq: 2 });
  const second = await queue.enqueue({ kind: "post", author: "Ben", text: "three", seq: 1 });

  assert.ok(first.ok && second.ok && !rejected.ok);
  assert.equal(first.update.seq, 1);
  assert.equal(second.update.seq, 2);
  assert.deepStrictEqual(written.map((update) => update.seq), [1, 2]);
  assert.equal(store.nextSeq, 3);
});

// Feature: ghost-line, Property 1: Sequence Number Integrity
// **Validates: Requirements 16.1, 20.1**
test("Property 1: concurrent posts, claims and resolves, accepted and rejected, get exactly seq 1..N from one series", async () => {
  const seen = { claim: 0, resolve: 0, rejectedClaim: 0, rejectedResolve: 0 };
  const mixedArb = fc.tuple(
    scriptArb(10),
    fc.array(
      fc.record({ sequential: fc.boolean(), steps: scriptArb(8) }),
      { minLength: 1, maxLength: 4 },
    ),
    fc.array(suppliedSeqArb, { minLength: 1, maxLength: 6 }),
    scheduleArb,
  );
  await fc.assert(
    fc.asyncProperty(mixedArb, async ([setup, submitters, supplied, schedule]) => {
      let cursor = 0;
      const nextDelay = (): number => schedule[cursor++ % schedule.length] ?? 0;
      let suppliedCursor = 0;
      /** A client-supplied seq must change nothing for claims and resolves either. */
      const withSeq = (action: PendingAction): PendingAction =>
        ({ ...action, seq: supplied[suppliedCursor++ % supplied.length] }) as PendingAction;

      const written: Update[] = [];
      let inFlight = 0;
      let maxInFlight = 0;
      const writer: EntryWriter = {
        async append(update) {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await yieldTurns(nextDelay());
          written.push(update);
          await yieldTurns(nextDelay());
          inFlight -= 1;
        },
      };
      const store = new TimelineStore();
      const notified: Update[] = [];
      const queue = new AppendQueue({
        writer,
        store,
        now: () => new Date("2025-01-31T12:00:00.000Z"),
        onAccepted: (update) => void notified.push(update),
      });

      // Setup phase: sequential, so Tasks exist for the concurrent phase to claim and resolve.
      const results: { action: PendingAction; result: ActionResult<Update> }[] = [];
      for (const step of setup) {
        const action = withSeq(actionFor(step, store));
        results.push({ action, result: await queue.enqueue(action) });
      }

      const batches = await Promise.all(
        submitters.map(async ({ sequential, steps }) => {
          await yieldTurns(nextDelay());
          const done: { action: PendingAction; result: ActionResult<Update> }[] = [];
          if (sequential) {
            for (const step of steps) {
              const action = withSeq(actionFor(step, store));
              done.push({ action, result: await queue.enqueue(action) });
              await yieldTurns(nextDelay());
            }
          } else {
            // All actions are built and sent in one synchronous pass, so they interleave in the queue.
            const actions = steps.map((step) => withSeq(actionFor(step, store)));
            const settled = await Promise.all(actions.map((action) => queue.enqueue(action)));
            done.push(...actions.map((action, index) => ({ action, result: settled[index]! })));
          }
          return done;
        }),
      );
      results.push(...batches.flat());

      const accepted: Update[] = [];
      for (const { action, result } of results) {
        if (!result.ok) {
          assert.ok(result.error.length > 0, "a rejection carries a reason");
          if (action.kind === "claim") seen.rejectedClaim += 1;
          if (action.kind === "resolve") seen.rejectedResolve += 1;
          continue;
        }
        assert.equal(result.update.kind, action.kind, "an accepted action keeps its kind");
        if (result.update.kind === "claim") seen.claim += 1;
        if (result.update.kind === "resolve") seen.resolve += 1;
        accepted.push(result.update);
      }

      const total = accepted.length;
      const expectedSeqs = Array.from({ length: total }, (_, index) => index + 1);
      const seqsOf = (updates: readonly Update[]): number[] => updates.map((update) => update.seq);
      assert.deepStrictEqual(seqsOf(accepted).sort((a, b) => a - b), expectedSeqs);

      const timeline = store.current();
      assert.deepStrictEqual(seqsOf(timeline), expectedSeqs);
      assert.deepStrictEqual(seqsOf(written), expectedSeqs);
      assert.deepStrictEqual(seqsOf(notified), expectedSeqs);
      assert.deepStrictEqual(written, timeline);
      assert.deepStrictEqual(notified, timeline);
      const bySeq = new Map(accepted.map((update) => [update.seq, update]));
      for (const update of timeline) {
        assert.deepStrictEqual(update, bySeq.get(update.seq));
      }
      // Rejected claims and resolves consumed no seq, and every write was one accepted Update.
      assert.equal(store.nextSeq, total + 1);
      assert.equal(written.length, total);
      assert.equal(maxInFlight, total === 0 ? 0 : 1);

      // A claim or resolve always follows the Task it targets.
      for (const update of timeline) {
        if (update.kind !== "post") {
          assert.ok(update.target < update.seq, `${update.kind} ${update.seq} targets ${update.target}`);
        }
      }
      for (const update of timeline) {
        if (update.kind === "post" && update.task) {
          assert.deepStrictEqual(store.taskView(update.seq), deriveTaskView(timeline, update.seq));
        }
      }
    }),
    { numRuns: 120 },
  );
  assert.ok(Object.values(seen).every((count) => count > 0), `the generator must cover every outcome: ${JSON.stringify(seen)}`);
});

// Feature: ghost-line, Property 1: Sequence Number Integrity
// **Validates: Requirements 16.1, 20.6**
test("Property 1: concurrent posts, claims, resolves and assigns, accepted and rejected, with a Manager configured, get exactly seq 1..N from one series", async () => {
  const seen = { assign: 0, rejectedAssign: 0 };
  await fc.assert(
    fc.asyncProperty(
      someManagerArb,
      assignScriptArb(10),
      mixedSubmittersArb(4, 10),
      fc.array(suppliedSeqArb, { minLength: 1, maxLength: 6 }),
      scheduleArb,
      scheduleArb,
      async (manager, setup, submitters, supplied, schedule, writerSchedule) => {
        let suppliedCursor = 0;
        /** A client-supplied seq must change nothing for assigns either. */
        const withSeq = (action: PendingAction): PendingAction =>
          ({ ...action, seq: supplied[suppliedCursor++ % supplied.length] }) as PendingAction;

        const memory = memoryTarget(manager, writerSchedule);
        const target: ActionTarget = {
          store: memory.store,
          queue: { enqueue: (action) => memory.queue.enqueue(withSeq(action)) },
        };
        const setupOutcomes = await runScript(target, setup, manager);
        const submitted = await runSubmitters(target, submitters, schedule, manager);

        const accepted: Update[] = [];
        for (const { action, result } of [...setupOutcomes, ...submitted]) {
          if (!result.ok) {
            assert.ok(result.error.length > 0, "a rejection carries a reason");
            if (action.kind === "assign") seen.rejectedAssign += 1;
            continue;
          }
          assert.equal(result.update.kind, action.kind, "an accepted action keeps its kind");
          if (result.update.kind === "assign") {
            seen.assign += 1;
            assert.equal(handleKey(result.update.author), manager.key);
          }
          accepted.push(result.update);
        }

        const total = accepted.length;
        const expectedSeqs = Array.from({ length: total }, (_, index) => index + 1);
        const seqsOf = (updates: readonly Update[]): number[] => updates.map((update) => update.seq);
        assert.deepStrictEqual(seqsOf(accepted).sort((a, b) => a - b), expectedSeqs);

        const timeline = memory.store.current();
        assert.deepStrictEqual(seqsOf(timeline), expectedSeqs);
        assert.deepStrictEqual(seqsOf(memory.written), expectedSeqs);
        assert.deepStrictEqual(seqsOf(memory.notified), expectedSeqs);
        assert.deepStrictEqual(memory.written, timeline);
        assert.deepStrictEqual(memory.notified, timeline);
        const bySeq = new Map(accepted.map((update) => [update.seq, update]));
        for (const update of timeline) {
          assert.deepStrictEqual(update, bySeq.get(update.seq));
        }
        // Rejected assigns consumed no seq, and every write was one accepted Update, one at a time.
        assert.equal(memory.store.nextSeq, total + 1);
        assert.equal(memory.written.length, total);
        assert.equal(memory.maxInFlight(), total === 0 ? 0 : 1);

        // A claim, resolve or assign always follows the Task it targets, and the derived views agree with the fold.
        for (const update of timeline) {
          if (update.kind !== "post") {
            assert.ok(update.target < update.seq, `${update.kind} ${update.seq} targets ${update.target}`);
          }
          if (update.kind === "post" && update.task) {
            assert.deepStrictEqual(memory.store.taskView(update.seq), deriveTaskView(timeline, update.seq));
          }
        }
      },
    ),
    { numRuns: 120 },
  );
  assert.ok(seen.assign > 0 && seen.rejectedAssign > 0, `the generator must cover accepted and rejected assigns: ${JSON.stringify(seen)}`);
});
