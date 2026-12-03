import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { AppendQueue } from "../server/append-queue.js";
import { parseDataFile, parseEntry, serializeEntry } from "../server/data-file.js";
import { TimelineStore } from "../server/timeline-store.js";
import type { ClaimUpdate, PostUpdate, ResolveUpdate, Update } from "../shared/types.js";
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

/** A single Entry of any Kind. */
const updateArb: fc.Arbitrary<Update> = fc.oneof(postArb(seqArb), claimArb, resolveArb);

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
// **Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5, 6.7, 6.8, 6.9, 6.10**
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
