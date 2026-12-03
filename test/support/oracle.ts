import assert from "node:assert/strict";
import { ALREADY_CLAIMED_PREFIX, ASSIGN_DISABLED_MESSAGE, NOT_MANAGER_PREFIX, WRITE_FAILURE_MESSAGE } from "../../server/append-queue.js";
import type { PendingAction } from "../../server/append-queue.js";
import type { ManagerConfig } from "../../server/manager.js";
import type { TimelineStore } from "../../server/timeline-store.js";
import type { Update } from "../../shared/types.js";
import type { StepOutcome } from "./actions.js";
import { handleKey } from "../../shared/validation.js";

/**
 * An independent model of what the queue must decide. It replays actions in the order the queue
 * received them, against a plain Map, and does not call the production derivation or the
 * queue. The tests compare it with what the queue answered.
 *
 * `decide` returns the first violated rule in the order the queue documents. The rule is a
 * criterion code so that a test can compare it with the rule an error message states.
 */
export type Criterion =
  | "invalid" // a post that breaks a field rule
  | "disabled" // 23.2 no Manager configured
  | "author" // 23.3 the submitting Handle breaks the Handle rules
  | "not-manager" // 23.4 the submitting Handle is not the Manager
  | "unknown" // 23.5 the Task_Id is not a Sequence_Number in the Timeline
  | "not-task" // 23.6 the Update is not a Task
  | "resolved" // 23.7 the Task is already resolved
  | "assignee" // 23.8 the Assignee breaks the Handle rules
  | "claimed" // a claim for a claimed Task
  | "note" // a Closing_Note that breaks its rules
  | "unclaimed" // a resolve for an open Task
  | "not-owner"; // a resolve by a Handle that is not the Owner

export type Decision = { ok: true } | { ok: false; criterion: Criterion; owner?: string };

export interface ModelTask {
  state: "open" | "claimed" | "resolved";
  /** Stored Handle of the latest accepted claim (author) or assign (assignee). */
  owner?: string;
  ownerKey?: string;
  note?: string;
  claims: number;
  assigns: number;
}

/** Handle rules, written out again here so the model does not depend on the production validator. */
export function isValidHandle(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (/\p{Cc}/u.test(trimmed)) return false;
  const length = [...trimmed.replace(/\s+/gu, " ")].length;
  return length >= 1 && length <= 32;
}

function isValidBounded(raw: unknown, max: number): boolean {
  if (typeof raw !== "string") return false;
  const length = [...raw.trim()].length;
  return length >= 1 && length <= max;
}

export class Oracle {
  /** One entry per accepted Update. Index 0 holds seq 1. `undefined` marks an Update that is not a Task. */
  private readonly timeline: (ModelTask | undefined)[] = [];
  readonly manager: ManagerConfig | null;

  constructor(manager: ManagerConfig | null) {
    this.manager = manager;
  }

  get nextSeq(): number {
    return this.timeline.length + 1;
  }

  task(taskId: number): ModelTask | undefined {
    return this.timeline[taskId - 1];
  }

  /** Every Task in Task_Id order. */
  tasks(): [number, ModelTask][] {
    const found: [number, ModelTask][] = [];
    this.timeline.forEach((task, index) => {
      if (task !== undefined) found.push([index + 1, task]);
    });
    return found;
  }

  private targetKind(target: unknown): "unknown" | "not-task" | ModelTask {
    if (typeof target !== "number" || !Number.isSafeInteger(target) || target < 1 || target >= this.nextSeq) {
      return "unknown";
    }
    return this.timeline[target - 1] ?? "not-task";
  }

  /** What the queue must answer for `action`, given every action accepted before it. */
  decide(action: PendingAction): Decision {
    switch (action.kind) {
      case "post": {
        const taskFlagOk = action.task === undefined || typeof action.task === "boolean";
        return isValidHandle(action.author) && isValidBounded(action.text, 500) && taskFlagOk
          ? { ok: true }
          : { ok: false, criterion: "invalid" };
      }
      case "claim": {
        if (!isValidHandle(action.author)) return { ok: false, criterion: "author" };
        const found = this.targetKind(action.target);
        if (found === "unknown" || found === "not-task") return { ok: false, criterion: found };
        if (found.state === "resolved") return { ok: false, criterion: "resolved" };
        if (found.state === "claimed") return { ok: false, criterion: "claimed", owner: found.owner as string };
        return { ok: true };
      }
      case "resolve": {
        if (!isValidHandle(action.author)) return { ok: false, criterion: "author" };
        if (!isValidBounded(action.note, 280)) return { ok: false, criterion: "note" };
        const found = this.targetKind(action.target);
        if (found === "unknown" || found === "not-task") return { ok: false, criterion: found };
        if (found.state === "resolved") return { ok: false, criterion: "resolved" };
        if (found.state === "open") return { ok: false, criterion: "unclaimed" };
        if (handleKey(action.author as string) !== found.ownerKey) {
          return { ok: false, criterion: "not-owner", owner: found.owner as string };
        }
        return { ok: true };
      }
      case "assign": {
        if (this.manager === null) return { ok: false, criterion: "disabled" };
        if (!isValidHandle(action.author)) return { ok: false, criterion: "author" };
        if (handleKey(action.author as string) !== this.manager.key) return { ok: false, criterion: "not-manager" };
        const found = this.targetKind(action.target);
        if (found === "unknown" || found === "not-task") return { ok: false, criterion: found };
        if (found.state === "resolved") return { ok: false, criterion: "resolved" };
        if (!isValidHandle(action.assignee)) return { ok: false, criterion: "assignee" };
        return { ok: true };
      }
    }
  }

  /** Applies an accepted Update. `update` is what the queue returned, so `seq` is the queue's. */
  accept(update: Update): void {
    if (update.seq !== this.nextSeq) {
      throw new Error(`model expected seq ${this.nextSeq} but the queue accepted seq ${update.seq}`);
    }
    switch (update.kind) {
      case "post":
        this.timeline.push(update.task ? { state: "open", claims: 0, assigns: 0 } : undefined);
        return;
      case "claim": {
        this.timeline.push(undefined);
        const task = this.timeline[update.target - 1] as ModelTask;
        task.state = "claimed";
        task.owner = update.author;
        task.ownerKey = handleKey(update.author);
        task.claims += 1;
        return;
      }
      case "assign": {
        this.timeline.push(undefined);
        const task = this.timeline[update.target - 1] as ModelTask;
        task.state = "claimed";
        task.owner = update.assignee;
        task.ownerKey = handleKey(update.assignee);
        task.assigns += 1;
        return;
      }
      case "resolve": {
        this.timeline.push(undefined);
        const task = this.timeline[update.target - 1] as ModelTask;
        task.state = "resolved";
        task.note = update.note;
        return;
      }
    }
  }
}

/** The rule that an error message states, or `write` for a failed Data_File write. */
export function classifyError(kind: PendingAction["kind"], error: string): Criterion | "write" {
  if (error === WRITE_FAILURE_MESSAGE) return "write";
  if (kind === "post") return "invalid";
  if (error === ASSIGN_DISABLED_MESSAGE) return "disabled";
  if (error.startsWith(NOT_MANAGER_PREFIX)) return "not-manager";
  if (error.startsWith("Handle must be")) return "author";
  if (error.startsWith("Assignee must be")) return "assignee";
  if (error.startsWith("Closing_Note must be")) return "note";
  if (error.startsWith("already claimed by ")) return "claimed";
  if (/ is unknown: /.test(error)) return "unknown";
  if (/ is not a Task$/.test(error)) return "not-task";
  if (/ is already resolved$/.test(error)) return "resolved";
  if (/ is not claimed$/.test(error)) return "unclaimed";
  if (/ is owned by /.test(error)) return "not-owner";
  throw new Error(`unrecognised rejection: ${error}`);
}

/**
 * Replays `outcomes` (in the order the queue received the actions) through a fresh `Oracle` and
 * checks every answer: accepted exactly when the model accepts, and a rejection states the
 * rule the model names, including the Owner or Manager it must name. `inspect` runs for each
 * outcome before the model applies it.
 */
export function verifyAgainstOracle(
  manager: ManagerConfig | null,
  outcomes: readonly StepOutcome[],
  inspect?: (outcome: StepOutcome, oracle: Oracle, index: number) => void,
): Oracle {
  const oracle = new Oracle(manager);
  outcomes.forEach((outcome, index) => {
    const { action, result } = outcome;
    const label = `outcome ${index} ${JSON.stringify(action)}`;
    inspect?.(outcome, oracle, index);
    const decision = oracle.decide(action);
    if (decision.ok) {
      assert.ok(result.ok, `${label} must be accepted, but was rejected: ${result.ok ? "" : result.error}`);
      assert.equal(result.update.kind, action.kind, label);
      oracle.accept(result.update);
      return;
    }
    assert.ok(!result.ok, `${label} must be rejected as ${decision.criterion}`);
    if (result.ok) return;
    assert.equal(classifyError(action.kind, result.error), decision.criterion, `${label}: ${result.error}`);
    if (decision.criterion === "claimed") {
      assert.equal(result.error, `${ALREADY_CLAIMED_PREFIX}${decision.owner}`, label);
    }
    if (decision.criterion === "not-owner") {
      const target = (action as { target: number }).target;
      assert.equal(result.error, `Task ${target} is owned by ${decision.owner}; only the Owner can resolve it`, label);
    }
    if (decision.criterion === "not-manager") {
      assert.equal(result.error, `${NOT_MANAGER_PREFIX}${(manager as ManagerConfig).handle}`, label);
    }
  });
  return oracle;
}

/** Every Task the model knows has the same state, Owner and Closing_Note in the store, and nothing else has a view. */
export function assertViewsMatch(oracle: Oracle, store: TimelineStore): void {
  for (const [taskId, task] of oracle.tasks()) {
    const view = store.taskView(taskId);
    assert.ok(view !== undefined, `Task ${taskId} has no view`);
    assert.equal(view.state, task.state, `Task ${taskId} state`);
    assert.equal(view.owner, task.owner, `Task ${taskId} Owner`);
    assert.equal(view.ownerKey, task.ownerKey, `Task ${taskId} Owner key`);
    assert.equal(view.note, task.note, `Task ${taskId} Closing_Note`);
  }
  for (const update of store.current()) {
    if (oracle.task(update.seq) === undefined) {
      assert.equal(store.taskView(update.seq), undefined, `Update ${update.seq} is not a Task`);
    }
  }
}
