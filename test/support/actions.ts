import fc from "fast-check";
import type { ClaimAction, PendingAction, PostAction, ResolveAction } from "../../server/append-queue.js";
import type { TimelineStore } from "../../server/timeline-store.js";
import type { ActionResult, Update } from "../../shared/types.js";

/**
 * Shared generators for tests that mix posts, claims and resolves. A script is a list of
 * steps. Targets and Owners are resolved against the live Timeline when a step runs, so the
 * same script gives valid and invalid claims and resolves, in whatever mix fast-check picks.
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
export function actionFor(step: Step, store: TimelineStore): PendingAction {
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
  }
}

/** Runs the steps one after another and returns what the queue answered for each. */
export async function runScript(target: ActionTarget, steps: readonly Step[]): Promise<StepOutcome[]> {
  const outcomes: StepOutcome[] = [];
  for (const step of steps) {
    const action = actionFor(step, target.store);
    outcomes.push({ action, result: await target.queue.enqueue(action) });
  }
  return outcomes;
}

/** Every Task as `TaskView` fields, in Task_Id order, for before/after comparisons. */
export function taskSnapshot(store: TimelineStore): unknown[] {
  return store
    .current()
    .filter((u) => u.kind === "post" && u.task)
    .map((u) => store.taskView(u.seq));
}
