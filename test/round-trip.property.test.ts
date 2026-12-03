import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { AppendQueue } from "../server/append-queue.js";
import { parseDataFile, parseEntry, serializeEntry } from "../server/data-file.js";
import { TimelineStore } from "../server/timeline-store.js";
import type { AssignUpdate, ClaimUpdate, PostUpdate, ResolveUpdate, Update } from "../shared/types.js";
import { validateHandle, validateText } from "../shared/validation.js";
import { runScript, scriptArb } from "./support/actions.js";

// Characters that stress JSON string escaping and line splitting.
const TRICKY_SEGMENTS = [
  '"',
  "\\",
  "\\n",
  "\\u2028",
  "'",
  "/",
  "{",
  "}",
  ",",
  ":",
  "é",
  "ñ",
  "日本語",
  "Привет",
  "😀",
  "👩‍👩‍👧",
  "🏳️‍🌈",
  " ",
  "  ",
];
// Whitespace and line separators that only text and notes may keep (a Handle is
// whitespace-collapsed and may not contain control characters).
const TEXT_ONLY_SEGMENTS = ["\n", "\r\n", "\t", "\u2028", "\u2029", "\r", "\u00a0"];

const codePointLength = (value: string): number => [...value].length;

/** Raw string drawn from tricky segments and arbitrary graphemes. */
function rawString(extraSegments: readonly string[]): fc.Arbitrary<string> {
  return fc
    .array(
      fc.oneof(
        { weight: 3, arbitrary: fc.constantFrom(...TRICKY_SEGMENTS, ...extraSegments) },
        { weight: 2, arbitrary: fc.string({ unit: "grapheme", maxLength: 6 }) },
      ),
      { minLength: 1, maxLength: 12 },
    )
    .map((parts) => parts.join(""));
}

/** A Handle exactly as validateHandle stores it. */
const handleArb: fc.Arbitrary<string> = rawString([])
  .map((raw) => validateHandle(raw))
  .filter((result) => result.ok)
  .map((result) => (result.ok ? result.value : ""));

/** Post text exactly as validateText stores it. */
const textArb: fc.Arbitrary<string> = rawString(TEXT_ONLY_SEGMENTS)
  .map((raw) => validateText(raw))
  .filter((result) => result.ok)
  .map((result) => (result.ok ? result.value : ""));

/** Closing_Note as stored: trimmed, 1 to 280 code points. */
const noteArb: fc.Arbitrary<string> = rawString(TEXT_ONLY_SEGMENTS)
  .map((raw) => raw.trim())
  .filter((note) => note.length > 0 && codePointLength(note) <= 280);

const seqArb = fc.integer({ min: 1, max: 1_000_000 });
const atArb = fc
  .date({ min: new Date("2000-01-01T00:00:00.000Z"), max: new Date("2100-12-31T23:59:59.999Z"), noInvalidDate: true })
  .map((date) => date.toISOString());

const postArb = (seq: fc.Arbitrary<number>): fc.Arbitrary<PostUpdate> =>
  fc.record(
    {
      seq,
      kind: fc.constant("post" as const),
      author: handleArb,
      text: textArb,
      task: fc.boolean(),
      at: atArb,
    },
    { noNullPrototype: true },
  );

const claimArb: fc.Arbitrary<ClaimUpdate> = fc.record(
  {
    seq: seqArb,
    kind: fc.constant("claim" as const),
    author: handleArb,
    target: seqArb,
    at: atArb,
  },
  { noNullPrototype: true },
);

const resolveArb: fc.Arbitrary<ResolveUpdate> = fc.record(
  {
    seq: seqArb,
    kind: fc.constant("resolve" as const),
    author: handleArb,
    target: seqArb,
    note: noteArb,
    at: atArb,
  },
  { noNullPrototype: true },
);

/**
 * An Assignee exactly as validateHandle(raw, 'Assignee') stores it. The raw input is padded
 * with newlines, tabs, carriage returns and U+2028 (all trimmed away) and may hold U+2028,
 * U+2029 and no-break spaces between words (each run collapses to one space). A newline or
 * tab inside the name is a control character, so the Assignee rules reject it. The stored
 * Assignee therefore never holds them, while quotes, backslashes, non-ASCII and emoji stay.
 */
const assigneePadArb: fc.Arbitrary<string> = fc
  .array(fc.constantFrom(...TEXT_ONLY_SEGMENTS), { maxLength: 3 })
  .map((parts) => parts.join(""));
const assigneeArb: fc.Arbitrary<string> = fc
  .tuple(assigneePadArb, rawString(["\u2028", "\u2029", "\u00a0"]), assigneePadArb)
  .map(([left, core, right]) => validateHandle(`${left}${core}${right}`, "Assignee"))
  .filter((result) => result.ok)
  .map((result) => (result.ok ? result.value : ""));

const assignArb: fc.Arbitrary<AssignUpdate> = fc.record(
  {
    seq: seqArb,
    kind: fc.constant("assign" as const),
    author: handleArb,
    target: seqArb,
    assignee: assigneeArb,
    at: atArb,
  },
  { noNullPrototype: true },
);

/** A single Entry of any Kind. */
const updateArb: fc.Arbitrary<Update> = fc.oneof(postArb(seqArb), claimArb, resolveArb, assignArb);

/** One generated step of a whole-sequence script. `kind` is a request, see buildSequence. */
interface SequenceStep {
  kind: "post" | "claim" | "resolve" | "assign";
  /** Selects among the Tasks that the request may target. */
  pick: number;
  author: string;
  text: string;
  task: boolean;
  note: string;
  assignee: string;
  at: string;
}

const sequenceStepArb: fc.Arbitrary<SequenceStep> = fc.record({
  kind: fc.constantFrom("post", "post", "claim", "resolve", "assign", "assign"),
  pick: fc.nat(1000),
  author: handleArb,
  text: textArb,
  task: fc.constantFrom(true, true, false),
  note: noteArb,
  assignee: assigneeArb,
  at: atArb,
});

/**
 * Builds a Data_File sequence that is valid under the structural rules of Requirements 15 and
 * 24 (criteria 1 to 3): seq runs 1..N, a claim targets an open Task, an assign targets an
 * earlier Task that is not resolved at that point (open or claimed, so it may re-assign), and
 * a resolve targets a claimed Task and is written by its current Owner (the latest claimer or
 * Assignee). A step whose request has no valid target becomes a Task post.
 */
function buildSequence(steps: readonly SequenceStep[]): Update[] {
  const updates: Update[] = [];
  const tasks = new Map<number, { state: "open" | "claimed" | "resolved"; owner?: string }>();
  const taskIdsIn = (...states: Array<"open" | "claimed">): number[] =>
    [...tasks].filter(([, task]) => (states as string[]).includes(task.state)).map(([id]) => id);

  for (const step of steps) {
    const seq = updates.length + 1;
    const open = taskIdsIn("open");
    const claimed = taskIdsIn("claimed");
    const assignable = taskIdsIn("open", "claimed");
    const choose = (ids: number[]): number => ids[step.pick % ids.length] as number;

    if (step.kind === "claim" && open.length > 0) {
      const target = choose(open);
      updates.push({ seq, kind: "claim", author: step.author, target, at: step.at });
      tasks.set(target, { state: "claimed", owner: step.author });
    } else if (step.kind === "assign" && assignable.length > 0) {
      const target = choose(assignable);
      updates.push({ seq, kind: "assign", author: step.author, target, assignee: step.assignee, at: step.at });
      tasks.set(target, { state: "claimed", owner: step.assignee });
    } else if (step.kind === "resolve" && claimed.length > 0) {
      const target = choose(claimed);
      const owner = tasks.get(target)?.owner as string;
      updates.push({ seq, kind: "resolve", author: owner, target, note: step.note, at: step.at });
      tasks.set(target, { state: "resolved", owner });
    } else {
      updates.push({ seq, kind: "post", author: step.author, text: step.text, task: step.task, at: step.at });
      if (step.task) tasks.set(seq, { state: "open" });
    }
  }
  return updates;
}

const mixedSequenceArb: fc.Arbitrary<Update[]> = fc
  .array(sequenceStepArb, { maxLength: 30 })
  .map((steps) => buildSequence(steps));

/** Independent check of the structure that buildSequence promises (Requirement 24, criteria 1 to 3). */
function assertAssignStructure(updates: readonly Update[]): void {
  const flags = new Map<number, { task: boolean; resolved: boolean }>();
  updates.forEach((update, index) => {
    assert.equal(update.seq, index + 1);
    if (update.kind === "post") flags.set(update.seq, { task: update.task, resolved: false });
    if (update.kind === "post") return;
    const target = flags.get(update.target);
    assert.ok(target !== undefined && update.target < update.seq, `Entry ${update.seq} targets an earlier Update`);
    assert.ok(target.task, `Entry ${update.seq} targets a Task`);
    if (update.kind === "assign") assert.ok(!target.resolved, `assign ${update.seq} targets an unresolved Task`);
    if (update.kind === "resolve") target.resolved = true;
  });
}

/** Posts with seq 1..N, the shape of a valid Data_File that needs no replay rules. */
const postSequenceArb: fc.Arbitrary<PostUpdate[]> = fc
  .array(postArb(fc.constant(1)), { maxLength: 15 })
  .map((posts) => posts.map((post, index) => ({ ...post, seq: index + 1 })));

function parseOk(line: string): Update {
  const result = parseEntry(line);
  assert.ok(result.ok, result.ok ? "" : `parseEntry rejected ${JSON.stringify(line)}: ${result.error}`);
  return result.value;
}

// Feature: ghost-line, Property 10: Serialization Round Trip
// **Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5, 6.7, 6.8, 6.9, 6.10, 6.11, 20.6**
test("Property 10: a single Entry of any Kind survives serialize and parse, and re-serializes identically", () => {
  fc.assert(
    fc.property(updateArb, (update) => {
      const line = serializeEntry(update);

      // One line: a single terminating "\n" and no other line break or separator.
      assert.ok(line.endsWith("\n"));
      const body = line.slice(0, -1);
      assert.ok(!/[\n\r\u2028\u2029]/.test(body), "Entry must be a single line");

      const parsed = parseOk(body);
      assert.deepStrictEqual(parsed, update);
      assert.equal(serializeEntry(parsed), line);
    }),
    { numRuns: 200 },
  );
});

// Feature: ghost-line, Property 10: Serialization Round Trip
// **Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5, 6.7, 6.8, 6.9, 6.10**
test("Property 10: a Data_File of post sequences round-trips through parseDataFile with no Incomplete_Tail", () => {
  fc.assert(
    fc.property(postSequenceArb, (posts) => {
      const text = posts.map((post) => serializeEntry(post)).join("");
      const result = parseDataFile(text);

      assert.ok("entries" in result, "malformed" in result ? `malformed: ${result.malformed.reason}` : "");
      assert.equal(result.incompleteTail, undefined);
      assert.deepStrictEqual(result.entries, posts);
      assert.equal(result.entries.map((entry) => serializeEntry(entry)).join(""), text);
    }),
    { numRuns: 100 },
  );
});

// Feature: ghost-line, Property 10: Serialization Round Trip
// **Validates: Requirements 6.2, 6.3, 6.4, 6.8, 6.9, 6.10**
test("Property 10: quotes, backslashes, newlines, tabs, U+2028/U+2029, non-ASCII and emoji round-trip (fixed example)", () => {
  const text = 'say "hi"\\ now\nnext\tline\u2028sep\u2029para ñ 日本 😀 \\n';
  const update: Update = {
    seq: 1,
    kind: "post",
    author: 'Ana "the \\ Ghost" ñ😀',
    text,
    task: true,
    at: "2025-01-31T12:00:00.000Z",
  };
  const line = serializeEntry(update);
  assert.ok(!/[\n\r\u2028\u2029]/.test(line.slice(0, -1)));
  assert.deepStrictEqual(parseOk(line.slice(0, -1)), update);
});

// Feature: ghost-line, Property 10: Serialization Round Trip
// **Validates: Requirements 6.8, 6.9, 20.5**
test("Property 10: a whole valid Data_File with claims and resolves round-trips through parseDataFile with no Incomplete_Tail", async () => {
  let withClaim = 0;
  let withResolve = 0;
  await fc.assert(
    fc.asyncProperty(scriptArb(30), async (script) => {
      // Build a valid sequence the way the server does: only accepted actions reach the Timeline.
      let tick = 0;
      const store = new TimelineStore();
      const queue = new AppendQueue({
        writer: { append: async () => undefined },
        store,
        now: () => new Date(Date.UTC(2025, 0, 31, 12, 0, 0) + (tick += 1) * 1000),
      });
      await runScript({ queue, store }, script);
      const updates = store.current();
      if (updates.some((update) => update.kind === "claim")) withClaim += 1;
      if (updates.some((update) => update.kind === "resolve")) withResolve += 1;

      const text = updates.map((update) => serializeEntry(update)).join("");
      for (const line of text.split("\n").slice(0, -1)) {
        assert.ok(!/[\n\r\u2028\u2029]/.test(line), "every Entry is a single line");
      }
      const result = parseDataFile(text);
      assert.ok("entries" in result, "malformed" in result ? `malformed: ${result.malformed.reason}` : "");
      assert.equal(result.incompleteTail, undefined);
      assert.deepStrictEqual(result.entries, updates);
      assert.equal(result.entries.map((entry) => serializeEntry(entry)).join(""), text);
    }),
    { numRuns: 150 },
  );
  assert.ok(withClaim > 0 && withResolve > 0, `the generator must cover claims (${withClaim}) and resolves (${withResolve})`);
});

// Feature: ghost-line, Property 10: Serialization Round Trip
// **Validates: Requirements 6.8, 6.9, 6.10, 6.11, 20.6**
test("Property 10: an assign Entry survives serialize and parse with the six fields, on one line", () => {
  fc.assert(
    fc.property(assignArb, (update) => {
      const line = serializeEntry(update);
      assert.ok(line.endsWith("\n"));
      const body = line.slice(0, -1);
      assert.ok(!/[\n\r\u2028\u2029]/.test(body), "Entry must be a single line");
      assert.deepStrictEqual(Object.keys(JSON.parse(body) as object), ["seq", "kind", "author", "target", "assignee", "at"]);

      const parsed = parseOk(body);
      assert.deepStrictEqual(parsed, update);
      assert.equal(serializeEntry(parsed), line);
    }),
    { numRuns: 200 },
  );
});

// Feature: ghost-line, Property 10: Serialization Round Trip
// **Validates: Requirements 6.8, 6.9, 6.10, 6.11, 20.6**
test("Property 10: an assign Entry whose Assignee has quotes, backslashes, non-ASCII and emoji round-trips (fixed example)", () => {
  const update: Update = {
    seq: 7,
    kind: "assign",
    author: 'Mgr "the \\ Boss" ñ',
    target: 3,
    assignee: 'Zoë "Z" \\ 日本語 😀 👩‍👩‍👧 \\n',
    at: "2025-01-31T12:00:00.000Z",
  };
  const line = serializeEntry(update);
  assert.ok(!/[\n\r\u2028\u2029]/.test(line.slice(0, -1)));
  assert.deepStrictEqual(parseOk(line.slice(0, -1)), update);
});

// Feature: ghost-line, Property 10: Serialization Round Trip
// **Validates: Requirements 6.11, 24.3**
test("Property 10: an assign Entry whose Assignee holds a newline, tab, U+2028 or U+2029 is not a valid Entry", () => {
  // The escapes appear in the file as \n, \t, \u2028 and \u2029. A Handle cannot hold a control
  // character, and a U+2028 or U+2029 would be stored as a plain space, so the Entry is malformed.
  for (const assignee of ["Ana\nLee", "Ana\tLee", "Ana\u2028Lee", "Ana\u2029Lee"]) {
    const line = serializeEntry({
      seq: 2,
      kind: "assign",
      author: "Mgr",
      target: 1,
      assignee,
      at: "2025-01-31T12:00:00.000Z",
    });
    assert.ok(!/[\n\r\u2028\u2029]/.test(line.slice(0, -1)), "even a malformed Entry stays on one line");
    assert.equal(parseEntry(line.slice(0, -1)).ok, false, `Assignee ${JSON.stringify(assignee)} must be rejected`);
  }
});

/** Serialization of a whole sequence, checked without the replay rules: one line per Entry. */
function assertLinesRoundTrip(updates: readonly Update[]): string {
  const text = updates.map((update) => serializeEntry(update)).join("");
  const lines = text.split("\n");
  assert.equal(lines.pop(), "", "the text ends with one newline");
  assert.equal(lines.length, updates.length, "one line per Entry");
  lines.forEach((line, index) => {
    assert.ok(!/[\r\u2028\u2029]/.test(line), "every Entry is a single line");
    assert.deepStrictEqual(parseOk(line), updates[index]);
  });
  return text;
}

// Feature: ghost-line, Property 10: Serialization Round Trip
// **Validates: Requirements 6.8, 6.9, 6.10, 6.11, 20.6**
test("Property 10: every Entry of a generated sequence with assigns round-trips line by line", () => {
  let withAssign = 0;
  let withReassign = 0;
  let withResolveAfterAssign = 0;
  fc.assert(
    fc.property(mixedSequenceArb, (updates) => {
      assertAssignStructure(updates);
      assertLinesRoundTrip(updates);

      const assigned = new Set<number>();
      for (const update of updates) {
        if (update.kind === "assign") {
          if (assigned.has(update.target)) withReassign += 1;
          assigned.add(update.target);
        } else if (update.kind === "resolve" && assigned.has(update.target)) {
          withResolveAfterAssign += 1;
        }
      }
      if (assigned.size > 0) withAssign += 1;
    }),
    { numRuns: 150 },
  );
  assert.ok(
    withAssign > 0 && withReassign > 0 && withResolveAfterAssign > 0,
    `the generator must cover assigns (${withAssign}), re-assigns (${withReassign}) and resolves after an assign (${withResolveAfterAssign})`,
  );
});

// Feature: ghost-line, Property 10: Serialization Round Trip
// **Validates: Requirements 6.8, 6.9, 6.10, 6.11, 20.6**
test(
  "Property 10: a whole valid Data_File with posts, claims, assigns and resolves round-trips through parseDataFile with no Incomplete_Tail",
  () => {
    fc.assert(
      fc.property(mixedSequenceArb, (updates) => {
        const text = assertLinesRoundTrip(updates);
        const result = parseDataFile(text);

        assert.ok("entries" in result, "malformed" in result ? `malformed: ${result.malformed.reason}` : "");
        assert.equal(result.incompleteTail, undefined);
        assert.deepStrictEqual(result.entries, updates);
        assert.equal(result.entries.map((entry) => serializeEntry(entry)).join(""), text);
      }),
      { numRuns: 150 },
    );
  },
);
