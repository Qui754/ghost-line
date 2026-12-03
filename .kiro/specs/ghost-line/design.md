# Design Document

## Overview

Ghost Line is a single Node.js/TypeScript process that serves a no-build, no-framework browser page over plain HTTP and Server-Sent Events (SSE). It has three capabilities layered on one append-only log: POST an Update, CLAIM a Task, and RESOLVE a Task. Every accepted action becomes one JSON Lines `Entry` in the `Data_File`; the server's in-memory `Timeline` is a cache rebuilt from that file at startup, and `Task_State` is always a pure derivation from the `Timeline`, never a separately stored value.

The design is delivered in the same two milestones as the requirements:

- **Milestone 1** (Requirements 1–10): the Update/Timeline/SSE/persistence/round-trip core, with the `task` flag already stored on a `Post_Update` but no claim/resolve behavior yet.
- **Milestone 2** (Requirements 11–20): Handle identity, CLAIM, RESOLVE, derived `Task_State`, the task board UI, and the two additional fast-check property suites.

Because Ghost Line's correctness hinges on a handful of universal rules — sequence numbers never collide or gap, the file round-trips exactly, a task is never owned twice — the design treats the server as a pure, single-writer state machine over the `Timeline`, wrapped by thin I/O adapters (HTTP, SSE, file). That separation is what makes the fast-check properties in Requirements 7, 19 and 20 practical: the state-machine core can be exercised directly, in memory, without a real network or disk for the bulk of the 100+ generated cases, while a smaller set of integration tests exercises the real HTTP/SSE/file adapters.

## Architecture

```mermaid
flowchart LR
    subgraph Browser_Client
        UI[Timeline + Task Board UI]
        ES[EventSource client]
        LS[(localStorage: Handle)]
    end

    subgraph Ghost_Line_Server
        HTTP[HTTP Router\nPOST /api/posts\nPOST /api/claims\nPOST /api/resolves\nGET /api/events]
        AQ[Append Queue\n(single-writer critical section)]
        TS[Timeline Store\n(in-memory array + Task index)]
        VAL[Validation]
        SER[Data_File Serializer/Parser]
        HUB[SSE Hub\n(broadcast + keep-alive)]
        STAT[Static Asset Server]
    end

    DF[(Data_File\nJSON Lines, append-only)]

    UI -- fetch POST --> HTTP
    HTTP --> VAL --> AQ
    AQ --> TS
    AQ --> SER
    SER --> DF
    AQ --> HUB
    ES <-- SSE stream --> HUB
    UI --> ES
    UI --> LS
    UI -- GET / assets --> STAT
    SER -. replay at startup .-> DF
```

### Why a single Append Queue

Node.js runs the server's JavaScript on one thread, but `fs` writes and HTTP handling are asynchronous, so two concurrent requests can otherwise interleave between "read current Task_State" and "write the Entry." Requirement 13 requires that concurrent claims resolve by lowest `Sequence_Number`, and Requirement 2 requires gapless, non-duplicate numbering under concurrency. The design funnels every accept-or-reject decision for every action kind (post, claim, resolve) through one `AppendQueue`: an async FIFO critical section that performs, atomically with respect to all other actions:

1. Re-validate the action against the **current** derived state (so a claim checks `Task_State` as of the moment it is actually its turn, not as of when the HTTP request arrived).
2. Assign the next `Sequence_Number` only if the action is accepted.
3. Build the `Entry`, append it to the `Data_File`, and `fsync` before returning.
4. Update the in-memory `Timeline` and `Task` index.
5. Broadcast the Update to the `SSE Hub`.
6. Resolve the HTTP response.

If any step after (2) fails (notably the file write), the queue rolls the attempt back before the next item runs: the `Sequence_Number` counter is only advanced after a confirmed successful flush, so a failed write never consumes a number and never produces a partial broadcast. This single-writer design is what makes Requirements 1.8, 2.4, 5.1, 5.2, 12.8, 13.6, 14.9, 16.1–16.2 and 19.6 hold by construction rather than by locking around the filesystem.

### Process layout

One Node.js process, no database server, no background workers. Dependencies are kept minimal:

- **Runtime**: Node.js built-ins only (`http`, `fs/promises`, `node:events`, `crypto` not required). No server-side web framework is required for three small POST routes, one SSE route and static file serving, so none is added, consistent with the "one small server" constraint.
- **Dev/test**: TypeScript compiler, `fast-check` for property-based tests, Node's built-in test runner (`node:test`) so no extra test-framework dependency is needed.
- **Browser**: plain HTML/CSS and TypeScript compiled to ES modules with `tsc`, no bundler, no UI framework, served as static files.

### Deployment

The same compiled output runs two ways with no code branching, only environment variables:

- **LAN mode**: `node dist/server.js` on a staff laptop, binds `0.0.0.0:3000` (or `$PORT`), `GHOST_LINE_DATA_FILE` defaults to `data/ghost-line.jsonl`, persists across restarts on local disk.
- **Free-host mode**: the host sets `PORT` and the app binds `0.0.0.0:$PORT`; `GHOST_LINE_DATA_FILE` may point at the host's ephemeral disk. The README documents that persistence is not guaranteed there (Requirement 9.6).

## Components and Interfaces

### 1. HTTP Router

Plain `http.Server` with a minimal path/method dispatch table:

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/` and static paths | Serve offline-only HTML/CSS/JS/font assets (Requirement 8) |
| `POST` | `/api/posts` | Submit a `Post_Update` (Requirement 1) |
| `POST` | `/api/claims` | Submit a `Claim_Update` (Requirement 12) |
| `POST` | `/api/resolves` | Submit a `Resolve_Update` (Requirement 14) |
| `GET` | `/api/events` | Open the SSE stream, optional `since` query param and `Last-Event-ID` header (Requirements 3, 4) |

Request bodies are capped at 4096 bytes while reading (Requirement 1.7) and parsed as JSON; a parse failure or oversize body is rejected before reaching validation.

```ts
interface ActionResult<TUpdate> {
  ok: true; update: TUpdate;
} | {
  ok: false; error: string; // human-readable, states the violated rule
}
```

### 2. Validation

Pure functions, one per field, each independent of I/O so they are directly usable by property tests:

```ts
function validateHandle(raw: string): { ok: true; handle: string } | { ok: false; error: string };
function validateText(raw: string): { ok: true; text: string } | { ok: false; error: string };
function validateTaskFlag(raw: unknown): { ok: true; task: boolean } | { ok: false; error: string };
function validateClosingNote(raw: string): { ok: true; note: string } | { ok: false; error: string };
function handleKey(handle: string): string; // trim, collapse whitespace, NFC, lower-case
```

All four validators share one shape: trim, check a length bound (1–32 for Handle, 1–500 for text, 1–280 for Closing_Note), reject control characters for Handle, and produce an error naming the violated rule. `handleKey` is the single normalization function used by every ownership comparison (Requirements 11.5–11.7).

### 3. Timeline Store

```ts
class TimelineStore {
  private entries: Update[] = [];     // ascending by seq, index 0 is seq 1
  private nextSeq: number = 1;
  private tasks: Map<number, TaskView> = new Map(); // keyed by Task_Id = seq of the Post_Update

  append(update: Update): void;               // used by replay and by AppendQueue after a successful write
  current(): readonly Update[];
  taskView(taskId: number): TaskView | undefined;
  deriveTaskView(taskId: number): TaskView;    // pure derivation, also used by the parser during replay
}

interface TaskView {
  taskId: number; text: string; author: string; postedAt: string;
  state: 'open' | 'claimed' | 'resolved';
  owner?: string;      // Handle as typed by the claimer, trimmed/collapsed
  ownerKey?: string;    // handleKey(owner), used for comparisons
  note?: string;
  claimSeq?: number; resolveSeq?: number;
}
```

`deriveTaskView` is a pure fold over the Entries seen so far for one `Task_Id`: it starts `open`; the first accepted `claim` targeting it moves it to `claimed` and records the Owner; the first accepted `resolve` moves it to `resolved` and records the `Closing_Note`. Because this fold is pure and total over any prefix of the `Timeline`, it is reused unchanged by (a) the live `AppendQueue` to decide whether a new claim/resolve is legal, (b) the startup replay to rebuild state, and (c) the Data_File parser to detect the semantic `Malformed_Entry` cases in Requirement 15.6 (second claim, claim/resolve on a non-Task, resolve by the wrong Handle_Key, resolve on an unclaimed Task).

### 4. Append Queue

```ts
type PendingAction =
  | { kind: 'post'; author: string; text: string; task: boolean }
  | { kind: 'claim'; author: string; target: number }
  | { kind: 'resolve'; author: string; target: number; note: string };

class AppendQueue {
  enqueue(action: PendingAction): Promise<ActionResult<Update>>;
}
```

Internally a promise chain (`this.tail = this.tail.then(() => runOne(action)))`) so actions execute strictly one at a time regardless of how many HTTP requests arrive concurrently. `runOne` re-derives the relevant `TaskView` from the **current** `TimelineStore` before deciding accept/reject, which is what gives Requirement 13's "lowest Sequence_Number wins" guarantee: the second of two concurrent claims is evaluated after the first has already been applied, so it sees `claimed` and is rejected.

### 5. Data_File Serializer / Parser

```ts
function serializeEntry(update: Update): string; // one line, UTF-8, ends with exactly one "\n"
function parseDataFile(text: string): {
  entries: Update[];
  incompleteTail?: { lineNumber: number; byteLength: number };
} | { malformed: { lineNumber: number; reason: string } };
```

`parseDataFile` processes lines in order, applying `TimelineStore.deriveTaskView`-equivalent replay rules as it goes so that semantic violations are caught during the same pass as syntactic/schema ones. It distinguishes the three outcomes required by Requirement 5: all-complete-and-valid, complete-with-a-skippable-`Incomplete_Tail`, or `Malformed_Entry` at or before some non-final line (which also covers a final line that is syntactically valid JSON but semantically invalid, per Requirement 5.15 — that is a `Malformed_Entry`, not an `Incomplete_Tail`).

Startup logic:

- All entries valid → load them, set `nextSeq = N + 1`.
- Trailing `Incomplete_Tail` only → log a warning naming the line number and byte count, truncate the file to the last complete newline boundary (removing only those trailing bytes), load the preceding entries, `nextSeq` follows the last complete entry.
- Any `Malformed_Entry` (syntactic or semantic) at or before the point of failure → print an error naming the line and reason, exit with a non-zero status, and perform **no** write to the `Data_File`.

### 6. SSE Hub

```ts
class SseHub {
  addStream(res: http.ServerResponse, sinceSeq: number): void; // sends catch-up, then keeps the stream open
  broadcast(update: Update): void; // writes "id: <seq>\ndata: <json>\n\n" to every open stream
  removeStream(res: http.ServerResponse): void; // on 'close', releases listeners/timers
}
```

Each event is written with an SSE `id:` field equal to the `Sequence_Number`, so a browser's native `EventSource` automatically remembers it and resends it as `Last-Event-ID` on an automatic reconnect — this satisfies "reconnect without refresh continues from `Last_Seen_Number`" (Requirement 4.3) largely for free. The server also accepts an explicit `?since=` query parameter for the very first connection (`Last_Seen_Number` 0, Requirement 4.2) and for a client-forced reconnect after it detects a gap (Requirement 3.7). If the incoming `since`/`Last-Event-ID` exceeds the highest `Sequence_Number` the server has, the hub sends a `reset` SSE event instead of catch-up data, instructing the client to discard its Timeline and restart from 0 (Requirement 4.5). An idle stream receives a `:keep-alive\n\n` comment at most every 15 seconds (Requirement 3.5), and `retry: 3000` is sent so native automatic reconnection honors the ≤5s requirement (Requirement 4.8).

### 7. Static Asset Server

Serves the compiled browser bundle, CSS and any bundled font files from the server's own filesystem with no dependency on `External_Resource`s (Requirement 8). A build-time check (part of the test suite, Requirement 8.4) scans every shipped file's `src`, `href`, `action`, `@import`, `url()`, `fetch(...)` and `new EventSource(...)` references for an absolute URL or protocol-relative prefix pointing off-origin.

### 8. Browser Client

Plain TypeScript modules, no framework:

- `handle.ts` — reads/writes the Handle to `localStorage`, exposes the current Handle and Handle validity to the rest of the UI, enabling/disabling post/claim/resolve controls (Requirement 11).
- `sse-client.ts` — wraps `EventSource`, tracks `Last_Seen_Number` in memory, detects sequence gaps and forces a reconnect with an explicit `since`, and drives the `Connection_Indicator` text (`connected` / `reconnecting`) from the `open`/`error` events (Requirements 3, 4).
- `timeline.ts` — a pure merge function `mergeUpdate(display: Update[], incoming: Update): Update[]` that inserts in `Sequence_Number` order and discards an already-present `Sequence_Number`; used both for live SSE events and for catch-up batches.
- `render.ts` — pure functions that turn an `Update` or a `TaskView` into DOM nodes/strings containing all the fields Requirements 1.9, 1.10, 16.5 and 17.1 require, and that decide which of CLAIM / RESOLVE+note / Owner-text / nothing to show for a `TaskView` given the viewer's current Handle (Requirement 17.2–17.5).
- `app.ts` — wires the above to the two forms (post, and per-task claim/resolve) and to fetch calls against `/api/*`.

## Data Models

```ts
type Kind = 'post' | 'claim' | 'resolve';

interface BaseUpdate {
  seq: number;        // Sequence_Number, positive integer, server-assigned
  kind: Kind;
  author: string;      // Handle as stored (trimmed, whitespace-collapsed, original case)
  at: string;           // ISO 8601 UTC timestamp
}

interface PostUpdate extends BaseUpdate {
  kind: 'post';
  text: string;         // 1-500 code points after trim
  task: boolean;
}

interface ClaimUpdate extends BaseUpdate {
  kind: 'claim';
  target: number;       // Task_Id = seq of the Post_Update being claimed
}

interface ResolveUpdate extends BaseUpdate {
  kind: 'resolve';
  target: number;       // Task_Id
  note: string;         // Closing_Note, 1-280 code points after trim
}

type Update = PostUpdate | ClaimUpdate | ResolveUpdate;
```

**Entry (on-disk, Requirement 6)**: one `Update` serialized by `JSON.stringify`, with keys `seq`, `kind`, `author`, plus `text`/`task` (post), `target` (claim), or `target`/`note` (resolve), and `at`; followed by exactly one `\n`. No field is ever removed or added across versions without a migration note, since the parser must accept everything a historical server wrote.

**TaskView (derived, never persisted directly, Requirement 15)**: see `TimelineStore.TaskView` above. It is recomputed from the `Timeline`, both on the server and conceptually on the client after catch-up, so the two can be asserted equal in tests.

**Validation result**: `{ ok: true; value: T } | { ok: false; error: string }`, used uniformly by every validator and by the `AppendQueue`'s decision step, so every rejection path produces the same shape of answer back out through the HTTP layer.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Sequence Number Integrity

For any sequence of post, claim and resolve actions (valid and invalid) submitted by any number of concurrent simulated submitters, the set of `Sequence_Number`s assigned to accepted actions is exactly `1..N` for the `N` accepted actions, with no duplicate and no gap, and rejected actions never consume a `Sequence_Number`, regardless of any `seq` field a submitter may have supplied.

**Validates: Requirements 2.1, 2.2, 2.3, 2.5, 2.7, 5.8, 7.1, 16.1, 20.1**

### Property 2: Per-Submitter Ordering

For any simulated submitter that performs several actions one after receiving each prior acknowledgment, that submitter's actions appear in the `Timeline` in the same order the submitter received the acknowledgments.

**Validates: Requirements 2.6, 7.2**

### Property 3: Rejection Leaves State Unchanged

For any accepted `Timeline` prefix and any subsequent post, claim or resolve action that is rejected for any validation reason (bad text/Handle/Task-flag/Closing_Note, unknown or wrong-state Task_Id, ownership mismatch, or a simulated write failure), the `Timeline`, the `Data_File` bytes and the next `Sequence_Number` after the attempt are identical to their values before the attempt, and no SSE event is produced.

**Validates: Requirements 1.8, 2.4, 5.2, 12.8, 13.6, 14.9, 19.6**

### Property 4: Catch-Up Completeness and Ordering

For any `Timeline` of mixed post/claim/resolve Updates and any requested `Last_Seen_Number` `k`, Catch_Up delivers exactly the Updates with `Sequence_Number` `k+1` through the current highest `N`, in ascending order, with content identical to the corresponding `Timeline` entries, and this holds even when new Updates are appended while Catch_Up is in progress and even when `k` exceeds `N` (in which case the server signals a full reset instead).

**Validates: Requirements 3.7, 4.1, 4.4, 4.5, 7.3, 16.4, 20.2**

### Property 5: Client/Server Task-View Consistency

For any `Timeline` and any `Sequence_Number` `N` it has been caught up to, the `Task_State`, `Owner` and `Closing_Note` the Browser_Client derives for every Task from the Updates it has received equal the `Task_State`, `Owner` and `Closing_Note` the Ghost_Line_Server derives from the `Timeline` up to `N`.

**Validates: Requirements 15.5**

### Property 6: Client Merge Confluence

For any set of Updates with distinct `Sequence_Number`s delivered to a Browser_Client in any order, with any of them possibly delivered more than once, the final displayed `Timeline` is the same ascending-by-`Sequence_Number`, duplicate-free list regardless of delivery order or repetition.

**Validates: Requirements 3.4, 3.6**

### Property 7: Restart Replay Determinism

For any sequence of accepted Updates written to the `Data_File`, restarting the Ghost_Line_Server and replaying the file produces a `Timeline` identical to the `Timeline` before the restart, derived `Task_State`/`Owner`/`Closing_Note` identical for every Task, and a next `Sequence_Number` that continues the series from `N+1`.

**Validates: Requirements 5.3, 5.4, 7.4, 15.4, 19.7**

### Property 8: Incomplete Tail Recovery

For any valid sequence of Entries and any truncation of the `Data_File` at a byte offset strictly inside the final Entry (of any Kind), startup succeeds, skips the `Incomplete_Tail` with a warning naming its line number and byte count, loads exactly the preceding complete Entries with their `Sequence_Number`s intact and no byte of any preceding Entry altered, assigns the next Update the `Sequence_Number` following the last complete Entry, and subsequent accepted Updates continue the series with no gap or duplicate such that the `Data_File` afterward parses to the preceding complete Entries followed by the new ones.

**Validates: Requirements 5.9, 5.10, 5.11, 5.12, 7.5, 7.6, 16.6, 20.3**

### Property 9: Malformed Entry Rejection

For any valid sequence of at least two Entries (of any Kind) and any corruption of a non-final Entry that makes it a `Malformed_Entry` — unparsable JSON, a schema violation, a broken `Sequence_Number` series, or a semantic violation during replay such as a second `Claim_Update` for one Task, a `Claim_Update`/`Resolve_Update` targeting a non-Task, a `Resolve_Update` whose Handle_Key differs from the Owner, or a `Resolve_Update` on an unclaimed Task — startup exits with a non-zero status and an error naming the offending line and reason, and the `Data_File` bytes remain byte-for-byte identical to the bytes before the startup attempt.

**Validates: Requirements 5.13, 5.14, 5.15, 6.6, 7.7, 15.6, 20.4**

### Property 10: Serialization Round Trip

For any valid sequence of Updates of any Kind — including text and Handles containing quotation marks, backslashes, newlines, tabs, non-ASCII characters, emoji, and the characters U+2028/U+2029 — serializing the sequence to `Data_File` text and parsing that text back produces a sequence of Updates equal to the original, and serializing the parsed sequence again produces text byte-identical to the first serialization.

**Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5, 6.7, 6.8, 6.9, 6.10, 20.5**

### Property 11: Field Length and Content Validation

For any candidate value of update text, Handle, or Closing_Note, the value is accepted if and only if, after trimming, its length in Unicode code points is within the field's bound (1–500 for text, 1–32 for Handle, 1–280 for Closing_Note) and, for Handle, it contains no control character; a rejected value produces an error message naming that field's rule.

**Validates: Requirements 1.4, 1.5, 1.6, 12.7, 14.4**

### Property 12: Handle_Key Normalization Idempotence

For any Handle string, computing its `Handle_Key` twice in a row (once directly, once by first storing/trimming/collapsing the Handle and computing the key again) yields the same result, and the stored/displayed Handle always equals the input trimmed and whitespace-collapsed with its original letter case preserved.

**Validates: Requirements 11.6**

### Property 13: Handle_Key Equivalence

For any two Handle strings that differ only in leading/trailing whitespace, internal whitespace run length, Unicode NFC-equivalent representation, or letter case, their `Handle_Key`s are equal, and the Ghost_Line_Server treats the two Handles as the same person for every ownership check; for any two Handles whose trimmed-collapsed-normalized-lower-cased forms differ, their `Handle_Key`s are not equal.

**Validates: Requirements 11.5, 11.7**

### Property 14: Claim Decision Correctness and Single Ownership

For any `Timeline` and any claim action, the claim is accepted if and only if its `Task_Id` identifies a Task whose current `Task_State` is `open`; among any set of claims submitted concurrently for the same open Task, exactly the one that is assigned the lowest `Sequence_Number` is accepted and every other is rejected with a message naming the resulting Owner; consequently, across any generated scenario, every Task has at most one accepted `Claim_Update` in the `Timeline`, and its `Owner` equals the Handle of that Claim_Update.

**Validates: Requirements 12.1, 12.2, 12.4, 12.5, 12.6, 13.1, 13.2, 13.3, 13.4, 13.5, 14.10, 19.1, 19.2, 19.3, 19.4, 19.5**

### Property 15: Resolve Decision Correctness

For any `Timeline` and any resolve action, the resolve is accepted if and only if its `Task_Id` identifies a Task whose current `Task_State` is `claimed`, the `Handle_Key` of the submitting Handle equals the `Handle_Key` of the current Owner, and the Closing_Note is valid per Property 11; otherwise the resolve is rejected with a message stating which condition failed (not claimed, already resolved, wrong owner naming the Owner, unknown Task_Id, not a Task, or invalid Closing_Note).

**Validates: Requirements 14.1, 14.2, 14.5, 14.6, 14.7, 14.8, 19.5**

### Property 16: Task State Transition Legality

For any `Timeline`, the derived `Task_State` of every Task, read at every prefix of the `Timeline` in order, only ever takes the sequence of values `open`, optionally then `claimed`, optionally then `resolved` — never skipping, repeating in reverse, or reaching a state through any other path — and is derived solely from the Entries in the `Data_File`, never from a separately stored value.

**Validates: Requirements 15.1, 15.3**

### Property 17: Rendering Completeness

For any Update of any Kind, the Browser_Client's rendered representation contains that Update's `Sequence_Number`, Handle, timestamp, and Kind-specific fields (text and the `[TASK]`/`Task_State` marker for a post that is a Task, the target `Task_Id` for a claim, the target `Task_Id` and `Closing_Note` for a resolve); and for any `TaskView`, the rendered task-list row contains the `Task_Id`, text, posting Handle, `Task_State`, Owner when present, and Closing_Note when present.

**Validates: Requirements 1.9, 1.10, 3.3, 16.3, 16.5, 17.1**

### Property 18: Task Control Visibility

For any `TaskView` and any viewer Handle, the rendered controls show CLAIM if and only if the Task's state is `open` and the viewer's Handle is non-empty after trimming; show RESOLVE and a Closing_Note field if and only if the state is `claimed` and the viewer's `Handle_Key` equals the Owner's `Handle_Key`; show the Owner as text with no RESOLVE control if and only if the state is `claimed` and the viewer's `Handle_Key` differs from the Owner's; and show neither CLAIM nor RESOLVE if and only if the state is `resolved`.

**Validates: Requirements 11.3, 17.2, 17.3, 17.4, 17.5**

## Error Handling

All rejections share one shape end to end: the `AppendQueue`'s decision step returns `{ ok: false, error: string }`; the HTTP router responds with a `4xx` status and `{ "error": string }`; the Browser_Client displays `error` in a labelled, high-contrast region (Requirement 17.9) and leaves the relevant input intact (Requirement 1.12). No partial state is ever produced: validation runs entirely before any file write, and the file write is flushed before the in-memory `Timeline`, the `Sequence_Number` counter, or the SSE broadcast are touched, so a late failure (e.g., disk full) cannot leave the three in disagreement.

| Failure | Server behavior | Client behavior |
|---|---|---|
| Invalid text/Handle/Task-flag/Closing_Note | Reject, name the rule, no state change | Show error, keep typed text (Req 1.12) |
| Oversize/non-JSON body | Reject at the HTTP layer before validation | Show error |
| Unknown/non-Task `target` | Reject, name the Task_Id or "not a Task" | Show error |
| Claim on claimed/resolved Task | Reject naming the Owner / "already resolved" | Show `already claimed by <Owner>` or similar, visible until dismissed (Req 13.8) |
| Resolve by non-Owner | Reject naming the Owner | Show error |
| `Data_File` append/flush failure | Reject with error, no SSE, seq unchanged | Show generic server error |
| Startup: trailing `Incomplete_Tail` | Log warning with line/byte count, truncate tail bytes, continue | N/A (server not yet serving) |
| Startup: `Malformed_Entry` (syntactic or semantic) anywhere but a skippable tail | Print error with line/reason, exit non-zero, file untouched | N/A |
| Configured port already in use | Exit non-zero naming the port (Req 9.7) | N/A |
| SSE stream drops | Release stream resources server-side (Req 3.8) | `Connection_Indicator` → `reconnecting` within 2s, auto-retry ≤5s (Req 4.7–4.8) |
| Client's `Last_Seen_Number` exceeds server's highest `Sequence_Number` | Send `reset` SSE event instead of catch-up | Discard displayed Timeline, re-request Catch_Up from 0 (Req 4.5) |

## Testing Strategy

**Dual approach.** Property-based tests (fast-check, ≥100 runs each) validate the universal rules in the Correctness Properties section above; example-based unit and integration tests cover concrete scenarios, UI state transitions, timing-based behavior, and facts about the fixed set of shipped files that are not meaningfully randomizable.

**Why PBT applies here.** The server's core — validation, the `AppendQueue`'s accept/reject decision, the serializer/parser, and `Task_State` derivation — is pure, input-driven logic with a large input space (arbitrary text/Handles/interleavings/corruptions) and clear universal invariants (gapless sequencing, round-trip identity, at-most-one-owner). That is exactly the profile property-based testing is suited to, and the requirements document explicitly mandates fast-check suites for it (Requirements 7, 19, 20).

**What stays example-based / integration / smoke, and why**: real SSE timing (keep-alive interval, 2-second delivery budget, reconnect backoff) is timer-driven and not meaningfully varied by input, so 1–3 timed integration tests are used instead of 100 iterations (Req 3.2, 3.5, 4.6–4.8, 12.3, 14.3, 17.6). Visual/layout facts (contrast ratio, touch-target size, 320px no-scroll, font stack, "no UI framework") are fixed-palette/fixed-markup checks, covered by a handful of example tests or, for actual pixel layout, left to manual/visual-regression review rather than unit tests (Req 10.1–10.7, 17.8–17.10). Deployment, README content, and `0.0.0.0`/port/env-var configuration are one-shot smoke or example checks, not properties (Req 5.5–5.6, 8.1–8.3, 8.5, 9.1–9.7, 18.1–18.5). The offline-assets scan (Req 8.4) runs once over the actual build output, enumerating a finite file set rather than generating inputs.

**Property test implementation notes**:

- Library: `fast-check`, run under Node's built-in test runner (`node --test`), each `fc.assert` configured with `{ numRuns: 100 }` or higher.
- Each test is tagged with a comment referencing its design property, format **Feature: ghost-line, Property {number}: {property title}**.
- Each correctness property above is implemented as a single property-based test; the simulated-concurrency properties (1, 2, 4, 7, 8, 9, 14, 19) drive the pure `AppendQueue`/`TimelineStore`/parser logic directly in memory (constructing interleavings explicitly rather than relying on real network races) so iteration is fast, with a smaller number of true end-to-end HTTP/SSE/file-system integration tests confirming the adapters wire up correctly.
- Generators reused across properties: arbitrary valid/invalid Handle, text, and Closing_Note strings (including the Unicode edge cases of Property 10); arbitrary interleavings of post/claim/resolve actions across several simulated Handles including case/whitespace variants of the same identity; arbitrary truncation/corruption of a serialized `Data_File`.

**Unit tests** (kept deliberately few, per-field/per-branch examples, not exhaustive): empty Data_File at startup creates one; env var override of the Data_File path; a concrete two-browser SSE delivery; the specific UI copy for each rejection message; the specific 44px/16px/7:1 CSS facts; the README content checks.
