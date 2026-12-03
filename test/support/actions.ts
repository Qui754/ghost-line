import fc from "fast-check";
import type {
  AssignAction,
  ClaimAction,
  PendingAction,
  PostAction,
  ResolveAction,
} from "../../server/append-queue.js";
import type { ManagerConfig } from "../../server/manager.js";
import type { TimelineStore } from "../../server/timeline-store.js";
import type { ActionResult, Update } from "../../shared/types.js";
import { handleKey } from "../../shared/validation.js";

/**
 * Shared generators for tests that mix posts, claims, resolves and assigns. A script is a list
 * of steps. Targets and Owners are resolved against the live Timeline when a step runs, so the
 * same script gives valid and invalid claims, resolves and assigns, in whatever mix fast-check
 * picks. `scriptArb` never produces an assign, so tests written before Milestone 3 keep their
 * meaning; `assignScriptArb` mixes assigns in.
 */

const PEOPLE: readonly string[] = ["Ana", "Ben Lee", "Cy", "Zoë"];
const pad = fc.constantFrom("", " ", "\t", "\n  ", "\u00a0");
type CaseMode = "as-is" | "upper" | "lower";

function applyCase(value: string, mode: CaseMode): string {
  return mode === "upper" ? value.toUpperCase() : mode === "lower" ? value.toLowerCase() : value;
}

/** A person typed with a case and padding variant. Variants of one person share a Handle_Key. */
interface PersonSpec {
  index: number;
  mode: CaseMode;
  left: string;
  right: string;
}

const personArb: fc.Arbitrary<PersonSpec> = fc.record({
  index: fc.integer({ min: 0, max: PEOPLE.length - 1 }),
  mode: fc.constantFrom<CaseMode>("as-is", "upper", "lower"),
  left: pad,
  right: pad,
});

function typed(person: PersonSpec): string {
  return `${person.left}${applyCase(PEOPLE[person.index]!, person.mode)}${person.right}`;
}

/** Which Update a claim or resolve aims at. */
export type TargetPick =
  | { type: "task"; index: number }
  | { type: "any"; index: number }
  | { type: "bad"; value: unknown };

const targetArb: fc.Arbitrary<TargetPick> = fc.oneof(
  { weight: 8, arbitrary: fc.nat(40).map((index): TargetPick => ({ type: "task", index })) },
  { weight: 2, arbitrary: fc.nat(40).map((index): TargetPick => ({ type: "any", index })) },
  {
    weight: 1,
    arbitrary: fc
      .constantFrom<unknown>(0, -1, 1.5, Number.NaN, 100_000, "1", null, undefined, true, {})
      .map((value): TargetPick => ({ type: "bad", value })),
  },
);

export type Step =
  | { type: "post"; person: PersonSpec; text: string; task: boolean | undefined }
  | { type: "claim"; person: PersonSpec; target: TargetPick }
  | {
      type: "resolve";
      /** `owner`: the current Owner under a spelling variant. `other`: the generated person. */
      as: "owner" | "other";
      person: PersonSpec;
      target: TargetPick;
      /** `undefined` makes the Closing_Note invalid in the way picked by `badNote`. */
      note: string | undefined;
      badNote: unknown;
    }
  | {
      type: "assign";
      /**
       * `manager`: the Manager_Handle with another letter case and padding (the generated
       * person when no Manager is configured). `other`: the generated person, who may still be
       * the Manager under another spelling. `bad`: an invalid submitting Handle.
       */
      as: "manager" | "other" | "bad";
      person: PersonSpec;
      badAuthor: unknown;
      target: TargetPick;
      /** `undefined` makes the Assignee invalid in the way picked by `badAssignee`. */
      assignee: PersonSpec | undefined;
      badAssignee: unknown;
    };

const textArb = fc.constantFrom("disk full", "server down 😀", "needs ñ review", "日本語", 'say "hi"\\ now', "  padded  ");
const noteArb = fc.constantFrom("fixed it", "rebooted 😀", "  trimmed note  ", "line one\nline two", 'quote " and \\ slash', "x".repeat(280));
const badNoteArb = fc.constantFrom<unknown>("", "   ", "\t\n", "x".repeat(281), 5, null, undefined, {});

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      type: fc.constant("post" as const),
      person: personArb,
      text: textArb,
      task: fc.constantFrom<boolean | undefined>(true, true, false, undefined),
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record({ type: fc.constant("claim" as const), person: personArb, target: targetArb }),
  },
  {
    weight: 5,
    arbitrary: fc.record({
      type: fc.constant("resolve" as const),
      as: fc.constantFrom<"owner" | "other">("owner", "owner", "other"),
      person: personArb,
      target: targetArb,
      note: fc.option(noteArb, { nil: undefined, freq: 8 }),
      badNote: badNoteArb,
    }),
  },
);

/** A script that starts with a Task post, so claims and resolves have something to act on. */
export const scriptArb = (maxSteps = 24): fc.Arbitrary<Step[]> =>
  fc
    .tuple(
      fc.record({ type: fc.constant("post" as const), person: personArb, text: textArb, task: fc.constant<boolean>(true) }),
      fc.array(stepArb, { maxLength: maxSteps }),
    )
    .map(([first, rest]) => [first, ...rest]);

const badAuthorArb = fc.constantFrom<unknown>("", "   ", "\t\n", "x".repeat(33), "a\u0007b", 5, null, undefined, {});
const badAssigneeArb = fc.constantFrom<unknown>("", "   ", "\n", "x".repeat(33), "a\tb", "a\u0007b", 5, null, undefined, {});

const assignStepArb: fc.Arbitrary<Step> = fc.record({
  type: fc.constant("assign" as const),
  as: fc.constantFrom<"manager" | "other" | "bad">("manager", "manager", "manager", "other", "bad"),
  person: personArb,
  badAuthor: badAuthorArb,
  target: targetArb,
  assignee: fc.option(personArb, { nil: undefined, freq: 8 }),
  badAssignee: badAssigneeArb,
});

/** Like `scriptArb`, with assigns mixed in. The first step is still a Task post. */
export const assignScriptArb = (maxSteps = 30): fc.Arbitrary<Step[]> =>
  fc
    .tuple(
      fc.record({ type: fc.constant("post" as const), person: personArb, text: textArb, task: fc.constant<boolean>(true) }),
      fc.array(
        fc.oneof({ weight: 5, arbitrary: stepArb }, { weight: 4, arbitrary: assignStepArb }),
        { maxLength: maxSteps },
      ),
    )
    .map(([first, rest]) => [first, ...rest]);

/** Several scripts for concurrent submitters. Each submitter sends its steps in order. */
export const submittersArb = (maxSubmitters = 4, maxSteps = 12): fc.Arbitrary<Step[][]> =>
  fc.array(fc.array(fc.oneof({ weight: 5, arbitrary: stepArb }, { weight: 4, arbitrary: assignStepArb }), { maxLength: maxSteps }), {
    minLength: 1,
    maxLength: maxSubmitters,
  });

/** The Task posts that open a scenario, so the submitters have Tasks to act on. */
export const taskPostsArb = (maxPosts = 6): fc.Arbitrary<Step[]> =>
  fc.array(
    fc.record({ type: fc.constant("post" as const), person: personArb, text: textArb, task: fc.constantFrom<boolean | undefined>(true, true, false, undefined) }),
    { minLength: 1, maxLength: maxPosts },
  );

/** A Manager configuration built the way `loadManagerConfig` builds it, from one of the generated people. */
function managerFor(index: number, mode: CaseMode): ManagerConfig {
  const handle = applyCase(PEOPLE[index]!, mode);
  return { handle, key: handleKey(handle) };
}

/** `ManagerConfig | null`: about one case in five has no Manager. */
export const managerArb: fc.Arbitrary<ManagerConfig | null> = fc.option(
  fc
    .tuple(fc.integer({ min: 0, max: PEOPLE.length - 1 }), fc.constantFrom<CaseMode>("as-is", "upper", "lower"))
    .map(([index, mode]) => managerFor(index, mode)),
  { nil: null, freq: 5 },
);

/** A configured Manager (never null). */
export const someManagerArb: fc.Arbitrary<ManagerConfig> = fc
  .tuple(fc.integer({ min: 0, max: PEOPLE.length - 1 }), fc.constantFrom<CaseMode>("as-is", "upper", "lower"))
  .map(([index, mode]) => managerFor(index, mode));

/** What the queue and store must offer for a script to run. */
export interface ActionTarget {
  queue: { enqueue(action: PendingAction): Promise<ActionResult<Update>> };
  store: TimelineStore;
}

export interface StepOutcome {
  action: PendingAction;
  result: ActionResult<Update>;
}

function resolveTarget(pick: TargetPick, store: TimelineStore): unknown {
  const timeline = store.current();
  if (pick.type === "bad") return pick.value;
  if (pick.type === "any") {
    return timeline.length === 0 ? 100_000 : timeline[pick.index % timeline.length]!.seq;
  }
  const taskIds = timeline.filter((u) => u.kind === "post" && u.task).map((u) => u.seq);
  return taskIds.length === 0 ? 100_000 : taskIds[pick.index % taskIds.length];
}

/** Builds the action for one step against the current Timeline. */
export function actionFor(step: Step, store: TimelineStore, manager: ManagerConfig | null = null): PendingAction {
  switch (step.type) {
    case "post": {
      const action: PostAction = { kind: "post", author: typed(step.person), text: step.text };
      if (step.task !== undefined) action.task = step.task;
      return action;
    }
    case "claim": {
      const action: ClaimAction = {
        kind: "claim",
        author: typed(step.person),
        target: resolveTarget(step.target, store),
      };
      return action;
    }
    case "resolve": {
      const target = resolveTarget(step.target, store);
      const view = typeof target === "number" ? store.taskView(target) : undefined;
      // The Owner's Handle in another spelling, or the generated person when there is no Owner.
      const author =
        step.as === "owner" && view?.owner !== undefined
          ? `${step.person.left}${applyCase(view.owner, step.person.mode)}${step.person.right}`
          : typed(step.person);
      const action: ResolveAction = {
        kind: "resolve",
        author,
        target,
        note: step.note ?? step.badNote,
      };
      return action;
    }
    case "assign": {
      const author =
        step.as === "bad"
          ? step.badAuthor
          : step.as === "manager" && manager !== null
            ? `${step.person.left}${applyCase(manager.handle, step.person.mode)}${step.person.right}`
            : typed(step.person);
      const action: AssignAction = {
        kind: "assign",
        author,
        target: resolveTarget(step.target, store),
        assignee: step.assignee === undefined ? step.badAssignee : typed(step.assignee),
      };
      return action;
    }
  }
}

/** Runs the steps one after another and returns what the queue answered for each. */
export async function runScript(
  target: ActionTarget,
  steps: readonly Step[],
  manager: ManagerConfig | null = null,
): Promise<StepOutcome[]> {
  const outcomes: StepOutcome[] = [];
  for (const step of steps) {
    const action = actionFor(step, target.store, manager);
    outcomes.push({ action, result: await target.queue.enqueue(action) });
  }
  return outcomes;
}

/** Yields to the event loop `turns` times, alternating microtask and macrotask turns. */
export async function yieldTurns(turns: number): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    if (i % 2 === 0) {
      await Promise.resolve();
    } else {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }
}

/**
 * Runs several submitters at once. Each submitter sends its steps in order and waits for each
 * answer, after a pause taken from `schedule`. The outcomes come back in the order the queue
 * received the actions, which is the order that decides every outcome.
 */
export async function runSubmitters(
  target: ActionTarget,
  submitters: readonly (readonly Step[])[],
  schedule: readonly number[],
  manager: ManagerConfig | null = null,
): Promise<StepOutcome[]> {
  let cursor = 0;
  const nextDelay = (): number => schedule[cursor++ % Math.max(1, schedule.length)] ?? 0;
  let order = 0;
  const all: { order: number; outcome: StepOutcome }[] = [];
  await Promise.all(
    submitters.map(async (steps) => {
      for (const step of steps) {
        await yieldTurns(nextDelay());
        const action = actionFor(step, target.store, manager);
        // enqueue is called synchronously after this counter is read, so the counter is the queue order.
        const mine = order++;
        const result = await target.queue.enqueue(action);
        all.push({ order: mine, outcome: { action, result } });
      }
    }),
  );
  return all.sort((a, b) => a.order - b.order).map((entry) => entry.outcome);
}

/** Every Task as `TaskView` fields, in Task_Id order, for before/after comparisons. */
export function taskSnapshot(store: TimelineStore): unknown[] {
  return store
    .current()
    .filter((u) => u.kind === "post" && u.task)
    .map((u) => store.taskView(u.seq));
}
