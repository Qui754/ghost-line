import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { ASSIGN_DISABLED_MESSAGE, NOT_MANAGER_PREFIX } from "../server/append-queue.js";
import type { ManagerConfig } from "../server/manager.js";
import { handleKey } from "../shared/validation.js";
import { assignScriptArb, managerArb, runScript, runSubmitters, submittersArb } from "./support/actions.js";
import { memoryTarget, scheduleArb } from "./support/memory.js";
import { assertViewsMatch, classifyError, isValidHandle, verifyAgainstOracle } from "./support/oracle.js";
import type { Criterion } from "./support/oracle.js";

// Feature: ghost-line, Property 19: Only the Manager Can Assign
// **Validates: Requirements 21.5, 22.1, 23.2, 23.3, 23.4, 23.5, 23.6, 23.7, 23.8, 23.9, 27.1, 27.2, 27.3, 27.6**
test("Property 19: an assign is accepted iff a Manager is configured, the submitter is the Manager, the Task is open or claimed and the Assignee is valid", async () => {
  const seen = new Map<Criterion | "accepted", number>();
  await fc.assert(
    fc.asyncProperty(
      managerArb,
      assignScriptArb(10),
      submittersArb(4, 10),
      scheduleArb,
      scheduleArb,
      async (manager, setup, submitters, schedule, writerSchedule) => {
        const target = memoryTarget(manager, writerSchedule);
        const setupOutcomes = await runScript(target, setup, manager);
        const submitted = await runSubmitters(target, submitters, schedule, manager);
        const outcomes = [...setupOutcomes, ...submitted];

        const oracle = verifyAgainstOracle(manager, outcomes, ({ action, result }, model) => {
          if (action.kind !== "assign") return;
          // The four conditions, written out from the Task state the model holds before this assign.
          const task = typeof action.target === "number" ? model.task(action.target) : undefined;
          const expected =
            manager !== null &&
            isValidHandle(action.author) &&
            handleKey(action.author as string) === manager.key &&
            task !== undefined &&
            task.state !== "resolved" &&
            isValidHandle(action.assignee);
          assert.equal(result.ok, expected, `assign ${JSON.stringify(action)}`);

          if (result.ok) {
            assert.ok(manager !== null, "an assign was accepted with no Manager configured");
            assert.equal(result.update.kind, "assign");
            if (result.update.kind === "assign") {
              assert.equal(handleKey(result.update.author), manager.key, "an accepted assign has the Manager as author");
            }
            seen.set("accepted", (seen.get("accepted") ?? 0) + 1);
          } else {
            const criterion = classifyError("assign", result.error);
            if (manager === null) {
              assert.equal(result.error, ASSIGN_DISABLED_MESSAGE);
            }
            if (criterion !== "write") seen.set(criterion, (seen.get(criterion) ?? 0) + 1);
          }
        });
        assertViewsMatch(oracle, target.store);

        // Every assign in the Timeline was made by the Manager, and with no Manager there is none.
        const assigns = target.store.current().filter((update) => update.kind === "assign");
        assert.ok(manager !== null || assigns.length === 0);
        for (const update of assigns) {
          assert.equal(handleKey(update.author), (manager as ManagerConfig).key);
        }
      },
    ),
    { numRuns: 150 },
  );
  for (const criterion of ["accepted", "disabled", "author", "not-manager", "unknown", "assignee"] as const) {
    assert.ok((seen.get(criterion) ?? 0) > 0, `the generator must cover ${criterion}: ${JSON.stringify([...seen])}`);
  }
});

// Feature: ghost-line, Property 19: Only the Manager Can Assign
// **Validates: Requirements 23.2, 23.3, 23.4, 23.5, 23.6, 23.7, 23.8, 23.9**
test("Property 19: with several violations at once the error is the first applicable check in the order of requirement 23.9 (fixed example)", async () => {
  const manager: ManagerConfig = { handle: "Max", key: "max" };
  const setup = [
    { kind: "post" as const, author: "Ana", text: "plain" },
    { kind: "post" as const, author: "Ana", text: "task", task: true },
    { kind: "post" as const, author: "Ben", text: "to resolve", task: true },
    { kind: "claim" as const, author: "Ben", target: 3 },
    { kind: "resolve" as const, author: "Ben", target: 3, note: "done" },
  ];
  const badAssignee = " ";

  const withManager = memoryTarget(manager);
  for (const action of setup) assert.ok((await withManager.queue.enqueue(action)).ok);
  const withoutManager = memoryTarget(null);
  for (const action of setup) assert.ok((await withoutManager.queue.enqueue(action)).ok);

  const error = async (target: typeof withManager, author: unknown, taskId: unknown, assignee: unknown): Promise<string> => {
    const result = await target.queue.enqueue({ kind: "assign", author, target: taskId, assignee });
    assert.equal(result.ok, false);
    return result.ok ? "" : result.error;
  };

  // 23.2: no Manager wins over every other violation, and a valid assign is rejected too.
  assert.equal(await error(withoutManager, "", 99, badAssignee), ASSIGN_DISABLED_MESSAGE);
  assert.equal(await error(withoutManager, "Max", 2, "Zoë"), ASSIGN_DISABLED_MESSAGE);
  // 23.3: an invalid submitting Handle.
  assert.equal(classifyError("assign", await error(withManager, "", 99, badAssignee)), "author");
  // 23.4: a valid Handle that is not the Manager, naming the Manager_Handle.
  assert.equal(await error(withManager, "Ana", 99, badAssignee), `${NOT_MANAGER_PREFIX}Max`);
  assert.equal(await error(withManager, "Maxx", 2, "Zoë"), `${NOT_MANAGER_PREFIX}Max`);
  // 23.5 to 23.7: the Task checks come in this order, before the Assignee.
  assert.equal(classifyError("assign", await error(withManager, " MAX ", 99, badAssignee)), "unknown");
  assert.equal(classifyError("assign", await error(withManager, "max", 1, badAssignee)), "not-task");
  assert.equal(classifyError("assign", await error(withManager, "mAx", 3, badAssignee)), "resolved");
  // 23.8: only the Assignee is wrong.
  assert.equal(classifyError("assign", await error(withManager, "Max", 2, badAssignee)), "assignee");
  // Nothing above consumed a Sequence_Number.
  assert.equal(withManager.store.nextSeq, setup.length + 1);
  assert.equal(withoutManager.store.nextSeq, setup.length + 1);
  // And the same assign with every field valid is accepted by the Manager under another spelling.
  const accepted = await withManager.queue.enqueue({ kind: "assign", author: "  mAX ", target: 2, assignee: "Zoë" });
  assert.ok(accepted.ok);
});
