import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { ALREADY_CLAIMED_PREFIX } from "../server/append-queue.js";
import type { ManagerConfig } from "../server/manager.js";
import type { TaskView } from "../shared/tasks.js";
import type { AssignUpdate, Update } from "../shared/types.js";
import { handleKey } from "../shared/validation.js";
import { assignScriptArb, runScript, runSubmitters, someManagerArb, submittersArb } from "./support/actions.js";
import { memoryTarget, scheduleArb } from "./support/memory.js";
import { assertViewsMatch, isValidHandle, verifyAgainstOracle } from "./support/oracle.js";

/** A small model of ownership: replays accepted Updates in ascending seq order and checks each rule as it goes. */
function foldOwners(timeline: readonly Update[]): Map<number, { state: string; owner?: string }> {
  const tasks = new Map<number, { state: string; owner?: string }>();
  for (const update of timeline) {
    if (update.kind === "post") {
      if (update.task) tasks.set(update.seq, { state: "open" });
      continue;
    }
    const task = tasks.get(update.target);
    assert.ok(task !== undefined, `${update.kind} ${update.seq} targets a Task`);
    if (update.kind === "claim") {
      assert.equal(task.state, "open", `claim ${update.seq} was accepted for a Task that is not open`);
      task.state = "claimed";
      task.owner = update.author;
    } else if (update.kind === "assign") {
      assert.notEqual(task.state, "resolved", `assign ${update.seq} was accepted for a resolved Task`);
      task.state = "claimed";
      task.owner = update.assignee;
    } else {
      assert.equal(task.state, "claimed", `resolve ${update.seq} was accepted for a Task that is not claimed`);
      assert.equal(handleKey(update.author), handleKey(task.owner as string), `resolve ${update.seq} was accepted from a Handle that is not the Owner`);
      task.state = "resolved";
    }
  }
  return tasks;
}

// Feature: ghost-line, Property 20: Owner After Assign and Sequence-Order Resolution
// **Validates: Requirements 22.2, 22.3, 22.4, 25.1, 25.3, 25.4, 25.5, 25.6, 25.7, 25.8, 27.4, 28.3, 28.5, 28.6**
test("Property 20: after every accepted assign the Task is claimed and the Assignee owns it, and the Owner matches a model that replays in seq order", async () => {
  const seen = { assign: 0, sameOwner: 0, resolveByOwner: 0, resolveRejectedNamingOwner: 0 };
  await fc.assert(
    fc.asyncProperty(
      someManagerArb,
      assignScriptArb(10),
      submittersArb(4, 10),
      scheduleArb,
      scheduleArb,
      async (manager, setup, submitters, schedule, writerSchedule) => {
        // The view of a Task at the moment an assign was accepted, read inside `onAccepted`.
        const afterAssign: { update: AssignUpdate; view: TaskView | undefined }[] = [];
        const target = memoryTarget(manager, writerSchedule, (update, store) => {
          if (update.kind === "assign") afterAssign.push({ update, view: store.taskView(update.target) });
        });
        const setupOutcomes = await runScript(target, setup, manager);
        const submitted = await runSubmitters(target, submitters, schedule, manager);
        const outcomes = [...setupOutcomes, ...submitted];

        const oracle = verifyAgainstOracle(manager, outcomes, ({ action, result }, model) => {
          if (action.kind === "assign" && result.ok) {
            const before = typeof action.target === "number" ? model.task(action.target) : undefined;
            if (before?.ownerKey !== undefined && before.ownerKey === handleKey(result.update.kind === "assign" ? result.update.assignee : "")) {
              seen.sameOwner += 1;
            }
          }
          if (action.kind !== "resolve") return;
          const task = typeof action.target === "number" ? model.task(action.target) : undefined;
          if (task?.state !== "claimed") return;
          // A resolve of a claimed Task passes only from the current Owner's Handle_Key.
          const noteOk = typeof action.note === "string" && action.note.trim().length > 0 && [...action.note.trim()].length <= 280;
          const authorOk = typeof action.author === "string" && handleKey(action.author) === task.ownerKey;
          if (noteOk && isValidHandle(action.author)) {
            assert.equal(result.ok, authorOk, `resolve ${JSON.stringify(action)} against Owner ${task.owner}`);
            if (result.ok) seen.resolveByOwner += 1;
            else if (result.error.includes(`is owned by ${task.owner};`)) seen.resolveRejectedNamingOwner += 1;
          }
        });
        assertViewsMatch(oracle, target.store);

        // After each accepted assign the Task was claimed, owned by the Assignee as stored.
        for (const { update, view } of afterAssign) {
          assert.ok(view !== undefined);
          assert.equal(view.state, "claimed");
          assert.equal(view.owner, update.assignee);
          assert.equal(view.ownerKey, handleKey(update.assignee));
          assert.equal(view.ownerSeq, update.seq);
          assert.equal(handleKey(update.author), manager.key);
        }
        seen.assign += afterAssign.length;

        // The derived Owner of every Task equals the model's, and the model finds no rule broken.
        const model = foldOwners(target.store.current());
        for (const [taskId, task] of model) {
          const view = target.store.taskView(taskId);
          assert.ok(view !== undefined);
          assert.equal(view.state, task.state);
          assert.equal(view.owner, task.owner);
        }
      },
    ),
    { numRuns: 150 },
  );
  assert.ok(
    seen.assign > 0 && seen.resolveByOwner > 0 && seen.resolveRejectedNamingOwner > 0,
    `the generator must cover assigns and resolves: ${JSON.stringify(seen)}`,
  );
});

const personArb = fc.constantFrom("Ana", "  ana ", "Ben   Lee", "CY", "Zoë");
const spellingArb = fc.constantFrom((handle: string) => handle, (handle: string) => handle.toUpperCase(), (handle: string) => ` ${handle.toLowerCase()}  `);
const tidy = (raw: string): string => raw.trim().replace(/\s+/gu, " ");

// Feature: ghost-line, Property 20: Owner After Assign and Sequence-Order Resolution
// **Validates: Requirements 25.6, 25.7, 25.8, 28.6**
test("Property 20: for a claim and an assign sent together for one open Task, the lower seq decides", async () => {
  await fc.assert(
    fc.asyncProperty(
      someManagerArb,
      personArb,
      personArb,
      spellingArb,
      fc.boolean(),
      scheduleArb,
      async (manager: ManagerConfig, claimer, assignee, spelling, claimFirst, writerSchedule) => {
        const target = memoryTarget(manager, writerSchedule);
        assert.ok((await target.queue.enqueue({ kind: "post", author: "Ana", text: "disk full", task: true })).ok);

        const claim = { kind: "claim" as const, author: claimer, target: 1 };
        const assign = { kind: "assign" as const, author: spelling(manager.handle), target: 1, assignee: assignee };
        // Both are queued in this synchronous pass, so the order of the two calls is the queue order.
        const [first, second] = claimFirst
          ? [target.queue.enqueue(claim), target.queue.enqueue(assign)]
          : [target.queue.enqueue(assign), target.queue.enqueue(claim)];
        const [a, b] = await Promise.all([first, second]);
        const view = target.store.taskView(1);
        assert.ok(view !== undefined);
        assert.equal(view.state, "claimed");
        assert.equal(view.owner, tidy(assignee), "the Assignee owns the Task");

        if (claimFirst) {
          // The claim came first: both are accepted, and the assign changes the Owner.
          assert.ok(a.ok && b.ok);
          assert.equal(a.update.seq, 2);
          assert.equal(b.update.seq, 3);
          assert.equal(view.claimSeq, 2);
          assert.equal(view.ownerSeq, 3);
        } else {
          // The assign came first: the claim is rejected and names the Assignee.
          assert.ok(a.ok && !b.ok);
          assert.equal(a.update.seq, 2);
          assert.equal(b.error, `${ALREADY_CLAIMED_PREFIX}${tidy(assignee)}`);
          assert.equal(view.claimSeq, undefined);
          assert.equal(view.ownerSeq, 2);
          assert.equal(target.store.nextSeq, 3);
        }
      },
    ),
    { numRuns: 120 },
  );
});

// Feature: ghost-line, Property 20: Owner After Assign and Sequence-Order Resolution
// **Validates: Requirements 25.4, 25.5, 25.8**
test("Property 20: after a re-assignment only the new Owner can resolve; the previous Owner and the Manager are rejected naming the Owner (fixed example)", async () => {
  const manager: ManagerConfig = { handle: "Max", key: "max" };
  const target = memoryTarget(manager);
  for (const action of [
    { kind: "post" as const, author: "Ana", text: "disk full", task: true },
    { kind: "claim" as const, author: "Ana", target: 1 },
    { kind: "assign" as const, author: "MAX", target: 1, assignee: "  Ben  " },
  ]) {
    assert.ok((await target.queue.enqueue(action)).ok);
  }
  const rejectedAna = await target.queue.enqueue({ kind: "resolve", author: "ana", target: 1, note: "done" });
  const rejectedMax = await target.queue.enqueue({ kind: "resolve", author: "Max", target: 1, note: "done" });
  assert.deepStrictEqual([rejectedAna, rejectedMax], [
    { ok: false, error: "Task 1 is owned by Ben; only the Owner can resolve it" },
    { ok: false, error: "Task 1 is owned by Ben; only the Owner can resolve it" },
  ]);
  assert.equal(target.store.nextSeq, 4);
  const accepted = await target.queue.enqueue({ kind: "resolve", author: "BEN", target: 1, note: "done" });
  assert.ok(accepted.ok);
  assert.equal(target.store.taskView(1)?.state, "resolved");
  // A resolved Task cannot be assigned again.
  const late = await target.queue.enqueue({ kind: "assign", author: "Max", target: 1, assignee: "Zoë" });
  assert.deepStrictEqual(late, { ok: false, error: "Task 1 is already resolved" });
});
