import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { ALREADY_CLAIMED_PREFIX, AppendQueue } from "../server/append-queue.js";
import type { ClaimAction } from "../server/append-queue.js";
import { parseDataFile, serializeEntry } from "../server/data-file.js";
import type { EntryWriter } from "../server/data-file-io.js";
import { TimelineStore } from "../server/timeline-store.js";
import { deriveTaskView } from "../shared/tasks.js";
import type { ActionResult, Update } from "../shared/types.js";
import { handleKey } from "../shared/validation.js";
import { assignScriptArb, managerArb, runScript, runSubmitters, submittersArb as mixedSubmittersArb } from "./support/actions.js";
import { memoryTarget, scheduleArb } from "./support/memory.js";
import { assertViewsMatch, verifyAgainstOracle } from "./support/oracle.js";

const pad = fc.constantFrom("", " ", "\t", "\n  ", "\u00a0");
// Inner gaps may not hold control characters (a tab inside a Handle is rejected), only space-like characters.
const gapArb = fc.constantFrom(" ", "  ", "\u00a0", " \u2003 ");
const baseHandles: readonly (readonly string[])[] = [["Ana"], ["Ben", "Lee"], ["Cy"], ["Zoë"]];

type CaseMode = "as-is" | "upper" | "lower";

function applyCase(word: string, mode: CaseMode): string {
  return mode === "upper" ? word.toUpperCase() : mode === "lower" ? word.toLowerCase() : word;
}

/** A Handle as typed, plus the value the server must store (trimmed, runs collapsed, case kept). */
interface HandleSpec {
  raw: string;
  stored: string;
}

/** Several people, each typed with case and whitespace variants, so Handle_Keys repeat across spellings. */
const handleArb: fc.Arbitrary<HandleSpec> = fc
  .tuple(
    fc.integer({ min: 0, max: baseHandles.length - 1 }),
    fc.constantFrom<CaseMode>("as-is", "upper", "lower"),
    pad,
    gapArb,
    pad,
  )
  .map(([index, mode, left, gap, right]) => {
    const words = baseHandles[index]!.map((word) => applyCase(word, mode));
    return { raw: `${left}${words.join(gap)}${right}`, stored: words.join(" ") };
  });

interface PostSpec {
  author: HandleSpec;
  task: boolean | undefined;
}

const postArb: fc.Arbitrary<PostSpec> = fc.record({
  author: handleArb,
  task: fc.constantFrom<boolean | undefined>(true, false, undefined),
});

/** Which Update a claim aims at, resolved when its round starts. */
type TargetSpec =
  | { type: "task"; index: number }
  | { type: "nonTask"; index: number }
  | { type: "unknown"; value: unknown };

const targetArb: fc.Arbitrary<TargetSpec> = fc.oneof(
  { weight: 6, arbitrary: fc.nat(40).map((index): TargetSpec => ({ type: "task", index })) },
  { weight: 2, arbitrary: fc.nat(40).map((index): TargetSpec => ({ type: "nonTask", index })) },
  {
    weight: 1,
    arbitrary: fc
      .constantFrom<unknown>(0, -1, 1.5, Number.NaN, 10_000, Number.MAX_SAFE_INTEGER, "1", null, undefined, true, {})
      .map((value): TargetSpec => ({ type: "unknown", value })),
  },
);

interface ClaimSpec {
  author: HandleSpec;
  target: TargetSpec;
}

interface Submitter {
  /** True: await each claim before sending the next. False: send all at once. */
  sequential: boolean;
  claims: ClaimSpec[];
}

const submittersArb: fc.Arbitrary<Submitter[]> = fc.array(
  fc.record({
    sequential: fc.boolean(),
    claims: fc.array(fc.record({ author: handleArb, target: targetArb }), { maxLength: 6 }),
  }),
  { minLength: 1, maxLength: 5 },
);

const scenarioArb = fc.record({
  posts: fc.array(postArb, { minLength: 1, maxLength: 10 }),
  postsSequential: fc.boolean(),
  // Two claim rounds: the second one meets Tasks the first already claimed, and claim Updates as targets.
  rounds: fc.tuple(submittersArb, submittersArb),
  schedule: fc.array(fc.integer({ min: 0, max: 4 }), { minLength: 1, maxLength: 60 }),
});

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

/** One claim as sent, with its position in the order the queue received it. */
interface Sent {
  order: number;
  author: HandleSpec;
  target: unknown;
  result: ActionResult<Update>;
}

// Feature: ghost-line, Property 14: Claim Decision Correctness and Single Ownership
// **Validates: Requirements 12.1, 12.2, 12.4, 12.5, 12.6, 13.1, 13.2, 13.3, 13.4, 13.5, 19.1, 19.2, 19.3, 19.4, 19.5**
test("Property 14: a claim is accepted iff its target is an open Task; the first of concurrent claims wins and every Task has one Owner", async () => {
  await fc.assert(
    fc.asyncProperty(scenarioArb, async ({ posts, postsSequential, rounds, schedule }) => {
      let cursor = 0;
      const nextDelay = (): number => schedule[cursor++ % schedule.length] ?? 0;

      // In-memory writer that records Entries after a random number of event-loop turns.
      const written: Update[] = [];
      const writer: EntryWriter = {
        async append(update) {
          await yieldTurns(nextDelay());
          written.push(update);
          await yieldTurns(nextDelay());
        },
      };
      const store = new TimelineStore();
      const queue = new AppendQueue({ writer, store, now: () => new Date("2025-01-31T12:00:00.000Z") });

      // Phase 1: create the posts. Task_Ids are only known once these complete.
      const postResults: ActionResult<Update>[] = [];
      const sendPost = (post: PostSpec, index: number): Promise<ActionResult<Update>> =>
        queue.enqueue({
          kind: "post",
          author: post.author.raw,
          text: `post ${index}`,
          ...(post.task === undefined ? {} : { task: post.task }),
        });
      if (postsSequential) {
        for (const [index, post] of posts.entries()) {
          postResults.push(await sendPost(post, index));
          await yieldTurns(nextDelay());
        }
      } else {
        postResults.push(...(await Promise.all(posts.map(sendPost))));
      }
      const taskIds = new Set<number>();
      for (const [index, result] of postResults.entries()) {
        assert.ok(result.ok, "every generated post is valid");
        if (posts[index]!.task === true) {
          taskIds.add(result.update.seq);
        }
      }
      assert.deepStrictEqual(
        written.map((update) => update.seq),
        posts.map((_, index) => index + 1),
      );

      // Phase 2: claims from several submitters at once, in two rounds.
      let sentCount = 0;
      const sent: Sent[] = [];
      for (const submitters of rounds) {
        const timeline = store.current();
        const tasks = [...taskIds].sort((a, b) => a - b);
        const nonTasks = timeline.map((update) => update.seq).filter((seq) => !taskIds.has(seq));
        const resolveTarget = (spec: TargetSpec): unknown => {
          switch (spec.type) {
            case "task":
              return tasks.length === 0 ? 10_000 : tasks[spec.index % tasks.length];
            case "nonTask":
              return nonTasks.length === 0 ? 10_000 : nonTasks[spec.index % nonTasks.length];
            case "unknown":
              return spec.value;
          }
        };

        const send = (claim: ClaimSpec): Promise<Sent> => {
          // Enqueue is called synchronously, so this counter is the queue's processing order.
          const order = sentCount++;
          const target = resolveTarget(claim.target);
          const action: ClaimAction = { kind: "claim", author: claim.author.raw, target };
          return queue.enqueue(action).then((result) => ({ order, author: claim.author, target, result }));
        };

        const roundSent = await Promise.all(
          submitters.map(async (submitter) => {
            await yieldTurns(nextDelay());
            if (submitter.sequential) {
              const results: Sent[] = [];
              for (const claim of submitter.claims) {
                results.push(await send(claim));
                await yieldTurns(nextDelay());
              }
              return results;
            }
            return Promise.all(submitter.claims.map(send));
          }),
        );
        sent.push(...roundSent.flat());
      }
      sent.sort((a, b) => a.order - b.order);
      assert.deepStrictEqual(
        sent.map((entry) => entry.order),
        sent.map((_, index) => index),
      );

      // Oracle: replay the claims in queue order against Tasks that start open.
      const owners = new Map<number, string>(); // Task_Id -> stored Handle of the accepted claim
      const claimSeqs = new Map<number, number>(); // Task_Id -> seq of the accepted claim
      let lastAcceptedSeq = posts.length;
      for (const entry of sent) {
        const { target, result } = entry;
        const label = `claim #${entry.order} on ${String(target)} by ${JSON.stringify(entry.author.raw)}`;
        const isTask = typeof target === "number" && taskIds.has(target);
        if (isTask && !owners.has(target)) {
          // An open Task: the claim is accepted, and it is the first claim the queue received for it.
          assert.ok(result.ok, `${label} targets an open Task and must be accepted`);
          assert.equal(result.update.kind, "claim");
          if (result.update.kind === "claim") {
            assert.equal(result.update.target, target);
            assert.equal(result.update.author, entry.author.stored);
          }
          assert.ok(result.update.seq > lastAcceptedSeq, "claims are numbered in queue order");
          lastAcceptedSeq = result.update.seq;
          owners.set(target, entry.author.stored);
          claimSeqs.set(target, result.update.seq);
        } else if (isTask) {
          // A claimed Task, including a repeat claim by the Owner under another spelling.
          assert.ok(!result.ok, `${label} targets a claimed Task and must be rejected`);
          assert.equal(result.error, `${ALREADY_CLAIMED_PREFIX}${owners.get(target)}`);
        } else {
          // Not a Task (a non-Task post, a claim Update, or an unknown id).
          assert.ok(!result.ok, `${label} does not target a Task and must be rejected`);
          assert.ok(!result.error.startsWith(ALREADY_CLAIMED_PREFIX), result.error);
        }
      }

      // Rejected claims consumed no seq: the accepted seqs are exactly 1..N.
      const timeline = store.current();
      const total = posts.length + owners.size;
      assert.deepStrictEqual(
        timeline.map((update) => update.seq),
        Array.from({ length: total }, (_, index) => index + 1),
      );
      assert.equal(store.nextSeq, total + 1);

      // The writer's entries equal the store's timeline.
      assert.deepStrictEqual(written, timeline);

      // Each Task has at most one accepted claim, its Owner is that claim's Handle, and the view agrees with the fold.
      const claims = timeline.filter((update) => update.kind === "claim");
      for (const taskId of taskIds) {
        const claimsOfTask = claims.filter((update) => update.kind === "claim" && update.target === taskId);
        assert.ok(claimsOfTask.length <= 1, `Task ${taskId} has ${claimsOfTask.length} claims`);
        const view = store.taskView(taskId);
        assert.ok(view !== undefined);
        assert.deepStrictEqual(view, deriveTaskView(timeline, taskId));
        const claim = claimsOfTask[0];
        if (claim === undefined) {
          assert.equal(view.state, "open");
          assert.equal(view.owner, undefined);
        } else {
          assert.equal(view.state, "claimed");
          assert.equal(view.owner, claim.author);
          assert.equal(view.owner, owners.get(taskId));
          assert.equal(view.claimSeq, claim.seq);
          assert.equal(view.claimSeq, claimSeqs.get(taskId));
        }
      }
      // Non-Tasks have no view in the store or in the fold.
      for (const update of timeline) {
        if (!taskIds.has(update.seq)) {
          assert.equal(store.taskView(update.seq), undefined);
          assert.equal(deriveTaskView(timeline, update.seq), undefined);
        }
      }
      assert.equal(claims.length, owners.size);

      // Replay (Requirements 19.1 to 19.5) accepts exactly what the queue accepted.
      const text = written.map(serializeEntry).join("");
      const parsed = parseDataFile(text);
      assert.ok("entries" in parsed, `replay rejected the file: ${JSON.stringify(parsed)}`);
      assert.equal(parsed.incompleteTail, undefined);
      assert.deepStrictEqual(parsed.entries, timeline);
    }),
    { numRuns: 150 },
  );
});

// Feature: ghost-line, Property 14: Claim Decision Correctness and Single Ownership
// **Validates: Requirements 13.2, 25.1, 25.2, 28.1, 28.2, 28.4**
test("Property 14: with assigns, every claimed or resolved Task has one Owner, at most one claim and none after an assign, and the Owner is the latest accepted claim or assign", async () => {
  const seen = { claim: 0, assign: 0, claimAfterAssign: 0, reassigned: 0 };
  await fc.assert(
    fc.asyncProperty(
      managerArb,
      assignScriptArb(8),
      mixedSubmittersArb(4, 10),
      scheduleArb,
      scheduleArb,
      async (manager, setup, submitters, schedule, writerSchedule) => {
        const target = memoryTarget(manager, writerSchedule);
        const setupOutcomes = await runScript(target, setup, manager);
        const submitted = await runSubmitters(target, submitters, schedule, manager);
        const outcomes = [...setupOutcomes, ...submitted];

        // The queue decided every claim, assign and resolve as the independent model does, in queue order.
        const oracle = verifyAgainstOracle(manager, outcomes);
        assertViewsMatch(oracle, target.store);

        const timeline = target.store.current();
        const taskIds = timeline.filter((update) => update.kind === "post" && update.task).map((update) => update.seq);

        // At every prefix of the Timeline.
        for (let k = 1; k <= timeline.length; k += 1) {
          const prefix = timeline.slice(0, k);
          for (const id of taskIds) {
            if (id > k) continue;
            const view = deriveTaskView(prefix, id);
            assert.ok(view !== undefined);
            const latest = [...prefix].reverse().find((u) => (u.kind === "claim" || u.kind === "assign") && u.target === id);
            if (latest === undefined) {
              assert.equal(view.state, "open", `Task ${id} at prefix ${k}`);
              assert.equal(view.owner, undefined);
              continue;
            }
            const expected = latest.kind === "assign" ? latest.assignee : latest.author;
            assert.notEqual(view.state, "open", `Task ${id} at prefix ${k}`);
            assert.equal(typeof view.owner, "string", `Task ${id} at prefix ${k} has one Owner`);
            assert.equal(view.owner, expected, `Task ${id} at prefix ${k}`);
            assert.equal(view.ownerKey, handleKey(expected));
            assert.equal(view.ownerSeq, latest.seq);
          }
        }

        // At most one accepted claim per Task, and none after the first assign for that Task.
        for (const id of taskIds) {
          const claims = timeline.filter((update) => update.kind === "claim" && update.target === id);
          assert.ok(claims.length <= 1, `Task ${id} has ${claims.length} claims`);
          const assigns = timeline.filter((update) => update.kind === "assign" && update.target === id);
          const firstAssign = assigns[0];
          const claim = claims[0];
          if (claim !== undefined && firstAssign !== undefined) {
            assert.ok(claim.seq < firstAssign.seq, `Task ${id} was claimed after an assign`);
          }
          seen.claim += claims.length;
          seen.assign += assigns.length;
          if (assigns.length > 1) seen.reassigned += 1;
        }
        for (const { action, result } of outcomes) {
          if (action.kind === "claim" && !result.ok && result.error.startsWith(ALREADY_CLAIMED_PREFIX)) {
            seen.claimAfterAssign += 1;
          }
        }
      },
    ),
    { numRuns: 150 },
  );
  assert.ok(seen.claim > 0 && seen.assign > 0 && seen.claimAfterAssign > 0, `the generator must cover claims and assigns: ${JSON.stringify(seen)}`);
});
