import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { createCore } from "../server/core.js";
import type { Core } from "../server/core.js";
import { StartupError } from "../server/data-file-io.js";
import { parseDataFile, serializeEntry } from "../server/data-file.js";
import type { PostUpdate, Update } from "../shared/types.js";
import { deriveTaskView } from "../shared/tasks.js";
import type { Step } from "./support/actions.js";
import { assignScriptArb, managerArb, runScript, scriptArb, someManagerArb, taskSnapshot } from "./support/actions.js";


// Pieces include 2, 3 and 4 byte UTF-8 characters, so a cut can fall inside a code point.
const word = fc
  .array(fc.constantFrom("a", "B", "7", "é", "日", "😀", "ñ"), { minLength: 1, maxLength: 10 })
  .map((parts) => parts.join(""));

interface PostSpec {
  author: string;
  text: string;
  task: boolean;
}

const postSpecArb: fc.Arbitrary<PostSpec> = fc.record({
  author: word,
  text: fc.array(word, { minLength: 1, maxLength: 4 }).map((words) => words.join(" ")),
  task: fc.boolean(),
});

/** A valid sequence of Entries with seq 1..n (n >= 1). A single Entry is the whole-file-is-one-Entry case. */
const entriesArb: fc.Arbitrary<Update[]> = fc
  .array(postSpecArb, { minLength: 1, maxLength: 6 })
  .map((specs) =>
    specs.map(
      (spec, index): PostUpdate => ({
        seq: index + 1,
        kind: "post",
        author: spec.author,
        text: spec.text,
        task: spec.task,
        at: new Date(Date.UTC(2025, 0, 31, 12, 0, 0) + index * 1000).toISOString(),
      }),
    ),
  );

/**
 * Where inside the final Entry to cut. `first` keeps one byte of the Entry (right after the last
 * newline of the preceding Entry, plus one byte). `lastButOne` drops only the final newline, which
 * leaves a complete JSON object without its terminator. `anywhere` is a position in between.
 */
type Cut = { kind: "first" } | { kind: "lastButOne" } | { kind: "anywhere"; pick: number };
const cutArb: fc.Arbitrary<Cut> = fc.oneof(
  fc.constant<Cut>({ kind: "first" }),
  fc.constant<Cut>({ kind: "lastButOne" }),
  fc.nat().map((pick): Cut => ({ kind: "anywhere", pick })),
);

/** Bytes kept from the final Entry: always in 1 .. entryLength - 1, so strictly inside it. */
function keptFromLast(cut: Cut, entryLength: number): number {
  switch (cut.kind) {
    case "first":
      return 1;
    case "lastButOne":
      return entryLength - 1;
    case "anywhere":
      return 1 + (cut.pick % (entryLength - 1));
  }
}

const postActionArb = fc.tuple(word, fc.array(word, { minLength: 1, maxLength: 3 })).map(([author, words]) => ({
  kind: "post" as const,
  author,
  text: words.join(" "),
}));

// Feature: ghost-line, Property 8: Incomplete Tail Recovery
// **Validates: Requirements 5.9, 5.10, 5.11, 5.12, 7.5, 7.6**
test("Property 8: a Data_File cut strictly inside its final Entry starts with a warning, keeps the preceding Entries byte for byte, and continues the series", async () => {
  await fc.assert(
    fc.asyncProperty(
      entriesArb,
      cutArb,
      fc.array(postActionArb, { minLength: 1, maxLength: 4 }),
      async (entries, cut, laterPosts) => {
        const dir = await mkdtemp(join(tmpdir(), "ghost-line-tail-"));
        try {
          const path = join(dir, "ghost-line.jsonl");
          const lines = entries.map((entry) => Buffer.from(serializeEntry(entry), "utf8"));
          const preceding = entries.slice(0, -1);
          const precedingBytes = Buffer.concat(lines.slice(0, -1));
          const last = lines[lines.length - 1] as Buffer;
          const kept = keptFromLast(cut, last.length);
          // The Incomplete_Tail is the `kept` bytes of the final Entry that remain in the cut file.
          const removed = kept;
          const truncated = Buffer.concat([precedingBytes, last.subarray(0, kept)]);
          assert.ok(kept >= 1 && kept < last.length, "the cut must be strictly inside the final Entry");
          await writeFile(path, truncated);

          // Startup succeeds and warns once, naming the line and the number of skipped bytes.
          const warnings: string[] = [];
          let tick = 0;
          const now = (): Date => new Date(Date.UTC(2026, 0, 1, 0, 0, 0) + (tick += 1) * 1000);
          const start = (): Promise<Core> => createCore({ dataFilePath: path, warn: (m) => void warnings.push(m), now });
          let core = await start();
          assert.equal(warnings.length, 1, `expected one warning, got ${JSON.stringify(warnings)}`);
          const warning = warnings[0] as string;
          assert.match(warning, new RegExp(`\\bline ${entries.length}\\b.*?\\b${removed} bytes\\b`), warning);

          // Exactly the preceding Entries are loaded; the skipped Entry is not part of the Timeline.
          assert.deepStrictEqual(core.store.current(), preceding);
          // The next Update takes the Sequence_Number after the last complete Entry.
          assert.equal(core.store.nextSeq, entries.length);

          // Only the tail bytes were removed; the preceding Entries are byte for byte unchanged.
          assert.ok((await readFile(path)).equals(precedingBytes), "the file must hold exactly the preceding Entries");

          // Later posts continue the series with no gap or duplicate.
          const accepted: Update[] = [];
          for (const action of laterPosts) {
            const result = await core.queue.enqueue(action);
            assert.ok(result.ok, "a valid post after recovery is accepted");
            assert.equal(result.update.seq, entries.length + accepted.length);
            accepted.push(result.update);
          }

          // The file parses back to the preceding Entries followed by the new ones, with no tail.
          const bytesAfter = await readFile(path);
          assert.ok(bytesAfter.subarray(0, precedingBytes.length).equals(precedingBytes));
          const parsed = parseDataFile(bytesAfter.toString("utf8"));
          assert.ok("entries" in parsed, "the recovered file must parse");
          assert.equal(parsed.incompleteTail, undefined);
          assert.deepStrictEqual(parsed.entries, [...preceding, ...accepted]);

          // A further restart finds a clean file and the same Timeline.
          const warningCount = warnings.length;
          core = await start();
          assert.equal(warnings.length, warningCount, "the recovered file must not warn again");
          assert.deepStrictEqual(core.store.current(), [...preceding, ...accepted]);
          assert.equal(core.store.nextSeq, preceding.length + accepted.length + 1);
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      },
    ),
    { numRuns: 100 },
  );
});

// Feature: ghost-line, Property 8: Incomplete Tail Recovery
// **Validates: Requirements 5.9, 5.10, 5.11, 5.12, 7.5, 7.6**
test("Property 8: a cut inside a multibyte character of the only Entry leaves an empty Timeline and the next seq is 1 (fixed example)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ghost-line-tail-"));
  try {
    const path = join(dir, "ghost-line.jsonl");
    const entry: PostUpdate = {
      seq: 1,
      kind: "post",
      author: "Ana",
      text: "日本😀",
      task: false,
      at: "2025-01-31T12:00:00.000Z",
    };
    const bytes = Buffer.from(serializeEntry(entry), "utf8");
    // Cut after the first byte of the 4-byte emoji, so the file ends in half a code point.
    const emojiStart = bytes.indexOf(Buffer.from("😀", "utf8"));
    assert.ok(emojiStart > 0);
    await writeFile(path, bytes.subarray(0, emojiStart + 1));

    const warnings: string[] = [];
    const core = await createCore({ dataFilePath: path, warn: (m) => void warnings.push(m) });
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] as string, new RegExp(`\\bline 1\\b.*?\\b${emojiStart + 1} bytes\\b`));
    assert.deepStrictEqual(core.store.current(), []);
    assert.equal(core.store.nextSeq, 1);
    assert.equal((await readFile(path)).length, 0);

    const result = await core.queue.enqueue({ kind: "post", author: "Ben", text: "again" });
    assert.ok(result.ok);
    assert.equal(result.update.seq, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// Feature: ghost-line, Property 9: Malformed Entry Rejection (companion check for a non-final Entry)
// **Validates: Requirements 5.13, 5.14**
test("a corrupted non-final Entry stops startup naming its line and leaves the file bytes unchanged", async () => {
  await fc.assert(
    fc.asyncProperty(
      entriesArb.filter((entries) => entries.length >= 2),
      fc.nat(),
      async (entries, pick) => {
        const dir = await mkdtemp(join(tmpdir(), "ghost-line-tail-"));
        try {
          const path = join(dir, "ghost-line.jsonl");
          const lines = entries.map((entry) => serializeEntry(entry));
          const badIndex = pick % (lines.length - 1); // any line except the final one
          lines[badIndex] = '{"seq":\n';
          const original = Buffer.from(lines.join(""), "utf8");
          await writeFile(path, original);

          await assert.rejects(
            createCore({ dataFilePath: path, warn: () => undefined }),
            (error: unknown) => error instanceof StartupError && error.lineNumber === badIndex + 1,
          );
          assert.ok((await readFile(path)).equals(original), "the Data_File must not change");
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      },
    ),
    { numRuns: 100 },
  );
});

// Feature: ghost-line, Property 8: Incomplete Tail Recovery
// **Validates: Requirements 16.6, 20.3**
test("Property 8: a Data_File with claim and resolve Entries cut inside its final Entry recovers the Task_State derived from the preceding complete Entries", async () => {
  await fc.assert(
    fc.asyncProperty(scriptArb(10), cutArb, scriptArb(6), async (script, cut, laterScript) => {
      const dir = await mkdtemp(join(tmpdir(), "ghost-line-tail-tasks-"));
      try {
        const path = join(dir, "ghost-line.jsonl");
        let tick = 0;
        const now = (): Date => new Date(Date.UTC(2025, 0, 31, 12, 0, 0) + (tick += 1) * 1000);
        // Build a valid file of posts, claims and resolves through the real queue.
        const writer = await createCore({ dataFilePath: path, warn: () => undefined, now });
        await runScript(writer, script);
        const entries = [...writer.store.current()];
        assert.ok(entries.length >= 1, "the script starts with an accepted Task post");

        const lines = entries.map((entry) => Buffer.from(serializeEntry(entry), "utf8"));
        const preceding = entries.slice(0, -1);
        const precedingBytes = Buffer.concat(lines.slice(0, -1));
        const last = lines[lines.length - 1] as Buffer;
        const kept = keptFromLast(cut, last.length);
        assert.ok(kept >= 1 && kept < last.length);
        await writeFile(path, Buffer.concat([precedingBytes, last.subarray(0, kept)]));

        const warnings: string[] = [];
        const start = (): Promise<Core> => createCore({ dataFilePath: path, warn: (m) => void warnings.push(m), now });
        let core = await start();
        assert.equal(warnings.length, 1, `expected one warning, got ${JSON.stringify(warnings)}`);
        assert.match(warnings[0] as string, new RegExp(`\\bline ${entries.length}\\b.*?\\b${kept} bytes\\b`));
        assert.deepStrictEqual(core.store.current(), preceding);
        assert.equal(core.store.nextSeq, entries.length);
        assert.ok((await readFile(path)).equals(precedingBytes), "the file must hold exactly the preceding Entries");

        // The Task_State after startup equals the one derived from the preceding complete Entries.
        for (const entry of preceding) {
          if (entry.kind === "post" && entry.task) {
            assert.deepStrictEqual(core.store.taskView(entry.seq), deriveTaskView(preceding, entry.seq));
          }
        }

        // The series continues, and a further restart keeps the same Timeline and Task views.
        await runScript(core, laterScript);
        const timeline = core.store.current();
        const tasks = taskSnapshot(core.store);
        assert.deepStrictEqual(timeline.map((update) => update.seq), timeline.map((_, index) => index + 1));
        const warningCount = warnings.length;
        core = await start();
        assert.equal(warnings.length, warningCount, "the recovered file must not warn again");
        assert.deepStrictEqual(core.store.current(), timeline);
        assert.deepStrictEqual(taskSnapshot(core.store), tasks);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }),
    { numRuns: 100 },
  );
});
/** An assign by the Manager of the first Task, sent last so that it can be the Entry that gets cut. */
const finalAssign: Step = {
  type: "assign",
  as: "manager",
  person: { index: 0, mode: "as-is", left: "", right: "" },
  badAuthor: undefined,
  target: { type: "task", index: 0 },
  assignee: { index: 3, mode: "as-is", left: "", right: "" },
  badAssignee: undefined,
};

// Feature: ghost-line, Property 8: Incomplete Tail Recovery
// **Validates: Requirements 16.6, 20.6**
test("Property 8: a Data_File with assign Entries cut inside its final Entry, including an assign, recovers the Task_State and Owner derived from the preceding complete Entries", async () => {
  const seen = { cutAssign: 0, assigns: 0 };
  await fc.assert(
    fc.asyncProperty(
      someManagerArb,
      assignScriptArb(10),
      fc.boolean(),
      cutArb,
      assignScriptArb(6),
      managerArb,
      async (manager, script, endWithAssign, cut, laterScript, restartManager) => {
        const dir = await mkdtemp(join(tmpdir(), "ghost-line-tail-assign-"));
        try {
          const path = join(dir, "ghost-line.jsonl");
          let tick = 0;
          const now = (): Date => new Date(Date.UTC(2025, 0, 31, 12, 0, 0) + (tick += 1) * 1000);
          // Build a valid file of posts, claims, assigns and resolves through the real queue.
          const writer = await createCore({ dataFilePath: path, warn: () => undefined, now, manager });
          await runScript(writer, endWithAssign ? [...script, finalAssign] : script, manager);
          const entries = [...writer.store.current()];
          assert.ok(entries.length >= 1, "the script starts with an accepted Task post");
          seen.assigns += entries.filter((entry) => entry.kind === "assign").length;
          if (entries[entries.length - 1]?.kind === "assign") seen.cutAssign += 1;

          const lines = entries.map((entry) => Buffer.from(serializeEntry(entry), "utf8"));
          const preceding = entries.slice(0, -1);
          const precedingBytes = Buffer.concat(lines.slice(0, -1));
          const last = lines[lines.length - 1] as Buffer;
          const kept = keptFromLast(cut, last.length);
          assert.ok(kept >= 1 && kept < last.length);
          await writeFile(path, Buffer.concat([precedingBytes, last.subarray(0, kept)]));

          const warnings: string[] = [];
          const start = (m: typeof manager | null): Promise<Core> =>
            createCore({ dataFilePath: path, warn: (w) => void warnings.push(w), now, manager: m });
          let core = await start(restartManager);
          assert.equal(warnings.length, 1, `expected one warning, got ${JSON.stringify(warnings)}`);
          assert.match(warnings[0] as string, new RegExp(`\\bline ${entries.length}\\b.*?\\b${kept} bytes\\b`));
          assert.deepStrictEqual(core.store.current(), preceding);
          assert.equal(core.store.nextSeq, entries.length);
          assert.ok((await readFile(path)).equals(precedingBytes), "the file must hold exactly the preceding Entries");

          // Task_State and Owner after startup equal those derived from the preceding complete Entries.
          for (const entry of preceding) {
            if (entry.kind === "post" && entry.task) {
              const derived = deriveTaskView(preceding, entry.seq);
              assert.deepStrictEqual(core.store.taskView(entry.seq), derived);
              assert.equal(core.store.taskView(entry.seq)?.owner, derived?.owner);
            }
          }

          // The series continues under the restart Manager, and a further restart keeps the Timeline and Task views.
          await runScript(core, laterScript, restartManager);
          const timeline = core.store.current();
          const tasks = taskSnapshot(core.store);
          assert.deepStrictEqual(timeline.map((update) => update.seq), timeline.map((_, index) => index + 1));
          const warningCount = warnings.length;
          core = await start(manager);
          assert.equal(warnings.length, warningCount, "the recovered file must not warn again");
          assert.deepStrictEqual(core.store.current(), timeline);
          assert.deepStrictEqual(taskSnapshot(core.store), tasks);
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      },
    ),
    { numRuns: 100 },
  );
  assert.ok(seen.assigns > 0 && seen.cutAssign > 0, `the generator must cover assigns and a cut assign: ${JSON.stringify(seen)}`);
});
