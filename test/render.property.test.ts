import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  formatAssignLine,
  formatClaimLine,
  formatLocalTime,
  formatPostLine,
  formatResolveLine,
  formatTaskRow,
  renderAssignLine,
  renderClaimLine,
  renderPostLine,
  renderResolveLine,
  renderTaskRow,
  taskRowLines,
} from "../client/render.js";
import type { ElementFactory } from "../client/render.js";
import type { TaskState, TaskView } from "../shared/tasks.js";
import type { AssignUpdate, ClaimUpdate, PostUpdate, ResolveUpdate } from "../shared/types.js";

/**
 * A minimal DOM: just enough of `HTMLElement` for the renderer. Only `textContent` is ever
 * assigned, so markup in a Handle or text stays literal. Reading `text()` gives what a
 * person would read: the text of every descendant, in order.
 */
class FakeElement {
  className = "";
  textContent = "";
  readonly attributes = new Map<string, string>();
  readonly children: FakeElement[] = [];
  constructor(readonly tag: string) {}
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  appendChild(child: FakeElement): FakeElement {
    this.children.push(child);
    return child;
  }
  text(): string {
    return this.textContent + this.children.map((child) => child.text()).join("");
  }
}

const doc: ElementFactory = { createElement: (tag) => new FakeElement(tag) as unknown as HTMLElement };
const textOf = (element: HTMLElement): string => (element as unknown as FakeElement).text();

// Free text that includes markup, template syntax, quotes, backslashes, newlines and non-ASCII.
const special = fc.constantFrom(
  "<b>bold</b>",
  "<script>alert(1)</script>",
  "${owner}",
  "`tick`",
  'say "hi"\\ now',
  "line one\nline two",
  "日本語 😀 ñ",
  "  padded  ",
  "&amp; <img src=x>",
);
const freeText = fc.oneof(fc.string({ minLength: 1, maxLength: 40 }), special);
const handleArb = fc.oneof(fc.string({ minLength: 1, maxLength: 32 }), fc.constantFrom("Ana", "Ben Lee", "Zoë", "<i>Cy</i>", "${x}"));
const seqArb = fc.integer({ min: 1, max: 1_000_000 });
const atArb = fc
  .date({ min: new Date("2000-01-01T00:00:00.000Z"), max: new Date("2100-01-01T00:00:00.000Z"), noInvalidDate: true })
  .map((date) => date.toISOString());

const postArb: fc.Arbitrary<PostUpdate> = fc.record({
  seq: seqArb,
  kind: fc.constant("post" as const),
  author: handleArb,
  at: atArb,
  text: freeText,
  task: fc.boolean(),
});
const claimArb: fc.Arbitrary<ClaimUpdate> = fc.record({
  seq: seqArb,
  kind: fc.constant("claim" as const),
  author: handleArb,
  at: atArb,
  target: seqArb,
});
const resolveArb: fc.Arbitrary<ResolveUpdate> = fc.record({
  seq: seqArb,
  kind: fc.constant("resolve" as const),
  author: handleArb,
  at: atArb,
  target: seqArb,
  note: freeText,
});
const assignArb: fc.Arbitrary<AssignUpdate> = fc.record({
  seq: seqArb,
  kind: fc.constant("assign" as const),
  author: handleArb,
  at: atArb,
  target: seqArb,
  assignee: handleArb,
});
const stateArb = fc.constantFrom<TaskState>("open", "claimed", "resolved");

/** A TaskView in each Task_State, with the Owner and Closing_Note present exactly when the state has them. */
const taskViewArb: fc.Arbitrary<TaskView> = fc
  .tuple(seqArb, freeText, handleArb, atArb, stateArb, handleArb, freeText)
  .map(([taskId, text, author, postedAt, state, owner, note]): TaskView => {
    const view: TaskView = { taskId, text, author, postedAt, state };
    if (state !== "open") view.owner = owner;
    if (state === "resolved") view.note = note;
    return view;
  });

const TIME = /^\d{2}:\d{2}:\d{2}$/;

// Feature: ghost-line, Property 17: Rendering Completeness
// **Validates: Requirements 1.9, 1.10, 3.3, 16.3, 16.5, 17.1**
test("Property 17: a post line shows its Sequence_Number, Handle, local time and text, and a Task post also shows its marker and no Task_State", () => {
  fc.assert(
    fc.property(postArb, (update) => {
      const element = renderPostLine(doc, update);
      const shown = textOf(element);
      assert.ok(shown.includes(`#${update.seq}`), `Sequence_Number missing in ${JSON.stringify(shown)}`);
      assert.ok(shown.includes(`${update.author}:`), "Handle missing");
      assert.ok(shown.includes(formatLocalTime(update.at)), "time missing");
      assert.match(formatLocalTime(update.at), TIME);
      assert.ok(shown.includes(update.text), "text missing");
      const expected = [`#${update.seq}`, formatLocalTime(update.at), `${update.author}:`];
      if (update.task) expected.push("[TASK]");
      expected.push(update.text);
      // The line is exactly these parts: a Task post carries the marker and no Task_State.
      assert.equal(shown, expected.join(" "));
      assert.equal(shown, formatPostLine(update));
      // The full timestamp is available as a tooltip on the time.
      const timeSpan = (element as unknown as FakeElement).children.find((child) => child.className === "at");
      assert.equal(timeSpan?.attributes.get("title"), update.at);
    }),
    { numRuns: 200 },
  );
});

// Feature: ghost-line, Property 17: Rendering Completeness
// **Validates: Requirements 1.10, 16.5, 17.1**
test("Property 17: a claim line reads '<handle> CLAIMED #<id>' with its Sequence_Number and local time", () => {
  fc.assert(
    fc.property(claimArb, (update) => {
      const shown = textOf(renderClaimLine(doc, update));
      assert.equal(shown, `#${update.seq} ${formatLocalTime(update.at)} ${update.author} CLAIMED #${update.target}`);
      assert.equal(shown, formatClaimLine(update));
    }),
    { numRuns: 200 },
  );
});

// Feature: ghost-line, Property 17: Rendering Completeness
// **Validates: Requirements 1.10, 16.5, 17.1**
test("Property 17: a resolve line reads '<handle> RESOLVED #<id>: <note>' with its Sequence_Number and local time", () => {
  fc.assert(
    fc.property(resolveArb, (update) => {
      const shown = textOf(renderResolveLine(doc, update));
      assert.equal(
        shown,
        `#${update.seq} ${formatLocalTime(update.at)} ${update.author} RESOLVED #${update.target}: ${update.note}`,
      );
      assert.equal(shown, formatResolveLine(update));
    }),
    { numRuns: 200 },
  );
});

// Feature: ghost-line, Property 17: Rendering Completeness
// **Validates: Requirements 16.3, 16.5**
test("Property 17: an assign line reads '<manager> ASSIGNED #<id> to <assignee>' with its Sequence_Number and local time", () => {
  fc.assert(
    fc.property(assignArb, (update) => {
      const shown = textOf(renderAssignLine(doc, update));
      assert.equal(
        shown,
        `#${update.seq} ${formatLocalTime(update.at)} ${update.author} ASSIGNED #${update.target} to ${update.assignee}`,
      );
      assert.equal(shown, formatAssignLine(update));
    }),
    { numRuns: 200 },
  );
});

// Feature: ghost-line, Property 17: Rendering Completeness
// **Validates: Requirements 3.3, 16.3, 17.1**
test("Property 17: a task row shows '#<id> [<STATE>] <text>', then 'posted by <poster>' with the Owner only when present, then the Closing_Note only when present", () => {
  fc.assert(
    fc.property(taskViewArb, (view) => {
      const STATE = { open: "OPEN", claimed: "CLAIMED", resolved: "RESOLVED" }[view.state];
      const expected = [`#${view.taskId} [${STATE}] ${view.text}`];
      expected.push(view.owner === undefined ? `posted by ${view.author}` : `posted by ${view.author} · owner: ${view.owner}`);
      if (view.note !== undefined) expected.push(`note: ${view.note}`);
      // The Owner is present exactly when claimed or resolved, the note exactly when resolved.
      assert.equal(view.owner !== undefined, view.state !== "open");
      assert.equal(view.note !== undefined, view.state === "resolved");

      // The DOM row has one block per line, and each reads exactly as expected.
      const row = renderTaskRow(doc, view) as unknown as FakeElement;
      assert.equal(row.className, "task-row");
      assert.deepStrictEqual(row.children.map((line) => line.tag), expected.map(() => "div"));
      assert.deepStrictEqual(row.children.map((line) => line.text()), expected);

      // The plain-text formatter gives the same lines.
      assert.deepStrictEqual(taskRowLines(view), expected);
      assert.equal(formatTaskRow(view), expected.join("\n"));
    }),
    { numRuns: 200 },
  );
});

// Feature: ghost-line, Property 17: Rendering Completeness
// **Validates: Requirements 1.9, 17.1**
test("Property 17: markup in a Handle, text or note stays literal text and never becomes an element", () => {
  fc.assert(
    fc.property(postArb, claimArb, resolveArb, assignArb, taskViewArb, (post, claim, resolve, assign, view) => {
      const roots = [
        renderPostLine(doc, post),
        renderClaimLine(doc, claim),
        renderResolveLine(doc, resolve),
        renderAssignLine(doc, assign),
        renderTaskRow(doc, view),
      ] as unknown as FakeElement[];
      const tags = new Set<string>();
      const walk = (element: FakeElement): void => {
        tags.add(element.tag);
        element.children.forEach(walk);
      };
      roots.forEach(walk);
      assert.deepStrictEqual([...tags].sort(), ["div", "span"]);
    }),
    { numRuns: 100 },
  );
});
