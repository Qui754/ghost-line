# Design Document

## Overview

Ghost Line is a single Node.js/TypeScript process that serves a no-build, no-framework browser page over plain HTTP and Server-Sent Events (SSE). It has three capabilities layered on one append-only log: POST an Update, CLAIM a Task, and RESOLVE a Task. Milestone 3 adds a fourth, ASSIGN, which only the Manager can use. The Manager is the Handle named in the environment variable `GHOST_LINE_MANAGER`, so Ghost Line still has no login and keeps the Trusted_LAN model. Every accepted action becomes one JSON Lines `Entry` in the `Data_File`; the server's in-memory `Timeline` is a cache rebuilt from that file at startup, and `Task_State` is always a pure derivation from the `Timeline`, never a separately stored value.

The design is delivered in the same three milestones as the requirements:

- **Milestone 1** (Requirements 1–10): the Update/Timeline/SSE/persistence/round-trip core, with the `task` flag already stored on a `Post_Update` but no claim/resolve behavior yet.
- **Milestone 2** (Requirements 11–20): Handle identity, CLAIM, RESOLVE, derived `Task_State`, the task board UI, and the two additional fast-check property suites.
- **Milestone 3** (Requirements 21–28): the Manager identity read from `GHOST_LINE_MANAGER`, the ASSIGN action (`AssignUpdate`, `POST /api/assigns`), assign replay rules, single ownership after reassignment, the Manager's ASSIGN controls, the corrected Timeline line wording, the sorted task list with its Summary_Line, and the property tests for ASSIGN. Milestone 3 amends Properties 1, 3, 4, 7, 8, 9, 10, 14, 15, 16, 17 and 18 in place and adds Properties 19–22.

Because Ghost Line's correctness hinges on a handful of universal rules — sequence numbers never collide or gap, the file round-trips exactly, a task is never owned twice — the design treats the server as a pure, single-writer state machine over the `Timeline`, wrapped by thin I/O adapters (HTTP, SSE, file). That separation is what makes the fast-check properties in Requirements 7, 19 and 20 practical: the state-machine core can be exercised directly, in memory, without a real network or disk for the bulk of the 100+ generated cases, while a smaller set of integration tests exercises the real HTTP/SSE/file adapters.

Milestone 3 adds one design rule that shapes several components: **the Manager check happens only when a new assign is accepted, and replay never looks at the Manager.** The `AppendQueue` receives the Manager configured for the running process and checks every new assign against it. The Data_File parser and the startup loader receive no Manager input at all and validate `assign` Entries structurally, so a Data_File with `assign` Entries loads whether no Manager is configured or a different Manager is configured (Requirement 24).

## Architecture

```mermaid
flowchart LR
    subgraph Browser_Client
        UI[Timeline + Task Board UI]
        ES[EventSource client]
        LS[(localStorage: Handle)]
    end

    subgraph Ghost_Line_Server
        HTTP[HTTP Router\nPOST /api/posts\nPOST /api/claims\nPOST /api/resolves\nPOST /api/assigns\nGET /api/manager\nGET /api/events]
        CFG[Manager Config\nGHOST_LINE_MANAGER\nread once at startup]
        AQ[Append Queue\n(single-writer critical section)]
        TS[Timeline Store\n(in-memory array + Task index)]
        VAL[Validation]
        SER[Data_File Serializer/Parser]
        HUB[SSE Hub\n(broadcast + keep-alive)]
        STAT[Static Asset Server]
    end

    DF[(Data_File\nJSON Lines, append-only)]

    UI -- fetch POST --> HTTP
    UI -- GET /api/manager --> HTTP
    CFG -- Manager for new assigns only --> AQ
    CFG -- Manager_Handle or null --> HTTP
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

1. Re-validate the action against the **current** derived state (so a claim checks `Task_State` as of the moment it is actually its turn, not as of when the HTTP request arrived). For an assign this step also performs the Manager check, in the rejection order of Requirement 23.9.
2. Assign the next `Sequence_Number` only if the action is accepted.
3. Build the `Entry`, append it to the `Data_File`, and `fsync` before returning.
4. Update the in-memory `Timeline` and `Task` index.
5. Broadcast the Update to the `SSE Hub`.
6. Resolve the HTTP response.

If any step after (2) fails (notably the file write), the queue rolls the attempt back before the next item runs: the `Sequence_Number` counter is only advanced after a confirmed successful flush, so a failed write never consumes a number and never produces a partial broadcast. This single-writer design is what makes Requirements 1.8, 2.4, 5.1, 5.2, 12.8, 13.6, 14.9, 16.1–16.2, 19.6, 23.10 and 25.6 hold by construction rather than by locking around the filesystem.

Milestone 3 reuses this queue for ASSIGN without a second code path. Because a claim and an assign for one Task both pass through the same critical section, the one that receives the lower `Sequence_Number` is evaluated first and the other is evaluated against the resulting state. A claim that loses to an assign sees `claimed` and is rejected with `already claimed by <Assignee>`. An assign that comes after a claim sees `claimed` and is accepted as a reassignment, so the Owner becomes the Assignee (Requirement 25.6–25.8).

### Authorization split: Manager check at acceptance, structural checks at replay

The Manager is checked in exactly one place, and replay is Manager-blind. This is a deliberate decision (see "Decisions" in requirements.md).

```mermaid
flowchart TB
    ENV[GHOST_LINE_MANAGER] --> LM[loadManagerConfig\nvalidateHandle]
    LM -- invalid value --> EXIT[print error naming the variable\nexit non-zero]
    LM -- unset --> NONE[manager = null\nASSIGN disabled]
    LM -- valid --> MGR[manager = handle and key]

    subgraph ACCEPT [Accept path for a new assign]
        REQ[POST /api/assigns] --> AQ[AppendQueue.runOne]
        NONE --> AQ
        MGR --> AQ
        AQ -- checks author key against manager key --> OUT[accept or reject]
    end

    subgraph REPLAY [Replay path at startup]
        DF[(Data_File)] --> PARSE[parseDataFile text\nno Manager parameter]
        PARSE -- structural checks only --> TL[Timeline and TaskViews]
    end
```

- **Accept path**: `AppendQueue` holds the `ManagerConfig` created at startup. It rejects an assign when no Manager is configured, and when the submitting `Handle_Key` differs from the Manager's `Handle_Key`. This is the only place an assign author is compared with a Manager.
- **Replay path**: `parseDataFile(text)` and the startup loader take no Manager argument. For an `assign` Entry they check only that the target is an earlier Update with the Task flag set, that the Task is not `resolved` at that point of the replay, and that `assignee` passes the Handle rules. They never compare `author` with any Manager. Starting with no Manager, or with a different Manager, therefore loads every structurally valid `assign` Entry, and only new assigns are checked against the current Manager (Requirements 21.7, 24.4).
- **Consequence for the process**: the Manager configuration is read and validated first at startup (an invalid value exits before the Data_File is touched), then handed to the `AppendQueue` and the router. The loader is called with the Data_File text alone.

### Process layout

One Node.js process, no database server, no background workers. Dependencies are kept minimal:

- **Runtime**: Node.js built-ins only (`http`, `fs/promises`, `node:events`, `crypto` not required). No server-side web framework is required for four small POST routes, one Manager-configuration route, one SSE route and static file serving, so none is added, consistent with the "one small server" constraint.
- **Dev/test**: TypeScript compiler, `fast-check` for property-based tests, Node's built-in test runner (`node:test`) so no extra test-framework dependency is needed.
- **Browser**: plain HTML/CSS and TypeScript compiled to ES modules with `tsc`, no bundler, no UI framework, served as static files.

### Deployment

The same compiled output runs two ways with no code branching, only environment variables:

- **LAN mode**: `node dist/server.js` on a staff laptop, binds `0.0.0.0:3000` (or `$PORT`), `GHOST_LINE_DATA_FILE` defaults to `data/ghost-line.jsonl`, persists across restarts on local disk.
- **Free-host mode**: the host sets `PORT` and the app binds `0.0.0.0:$PORT`; `GHOST_LINE_DATA_FILE` may point at the host's ephemeral disk. The README documents that persistence is not guaranteed there (Requirement 9.6).
- **Manager (both modes)**: `GHOST_LINE_MANAGER` is optional. Unset means no Manager and ASSIGN disabled. The README documents the variable, states that changing or removing it never prevents the loading of existing `assign` Entries, and states that only new assigns are checked against the current Manager (Requirements 21.7, 18.6).

## Components and Interfaces

### 1. HTTP Router

Plain `http.Server` with a minimal path/method dispatch table:

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/` and static paths | Serve offline-only HTML/CSS/JS/font assets (Requirement 8) |
| `POST` | `/api/posts` | Submit a `Post_Update` (Requirement 1) |
| `POST` | `/api/claims` | Submit a `Claim_Update` (Requirement 12) |
| `POST` | `/api/resolves` | Submit a `Resolve_Update` (Requirement 14) |
| `POST` | `/api/assigns` | Submit an `Assign_Update`, body `{ author, target, assignee }` (Requirements 22, 23) |
| `GET` | `/api/manager` | Return the Manager configuration: `{ "manager": "<Manager_Handle>" }` or `{ "manager": null }` when no Manager is configured (Requirement 26.1) |
| `GET` | `/api/events` | Open the SSE stream, optional `since` query param and `Last-Event-ID` header (Requirements 3, 4) |

Request bodies are capped at 4096 bytes while reading (Requirement 1.7) and parsed as JSON; a parse failure or oversize body is rejected before reaching validation. This is the first rejection of the assign order in Requirement 23.9 (criterion 23.1), and every later rejection comes from the `AppendQueue`.

Requirements 26.1 and 26.2 do not fix the form of the route that returns the Manager configuration. The design uses `GET /api/manager` with the JSON body shown in the table. The route reads the immutable `ManagerConfig` created at startup, never touches the `Timeline` or the `Data_File`, and is read once by the Browser_Client on page load. The Manager_Handle is public on the LAN by design, because the Browser_Client needs it to decide whether to show the ASSIGN controls.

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
// field names the rule owner in the error: 'Handle' (default), 'Assignee' or 'GHOST_LINE_MANAGER'
function validateHandle(raw: string, field?: string): { ok: true; handle: string } | { ok: false; error: string };
function validateText(raw: string): { ok: true; text: string } | { ok: false; error: string };
function validateTaskFlag(raw: unknown): { ok: true; task: boolean } | { ok: false; error: string };
function validateClosingNote(raw: string): { ok: true; note: string } | { ok: false; error: string };
function handleKey(handle: string): string; // trim, collapse whitespace, NFC, lower-case
```

All four validators share one shape: trim, check a length bound (1–32 for Handle, 1–500 for text, 1–280 for Closing_Note), reject control characters for Handle, and produce an error naming the violated rule. `handleKey` is the single normalization function used by every ownership comparison (Requirements 11.5–11.7) and by the Manager comparison (Requirement 21.5).

Milestone 3 adds no new validator. The Assignee of an assign and the value of `GHOST_LINE_MANAGER` follow the same Handle rules (1 to 32 characters after trimming, no control character), so both call `validateHandle` with a `field` label that names the Assignee or the variable in the error message (Requirements 21.4, 23.8). Replay also calls `validateHandle` on the stored `assignee`, which keeps the live check and the replay check identical.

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
  owner?: string;      // Handle of the latest accepted claim (its author) or assign (its assignee), trimmed/collapsed
  ownerKey?: string;    // handleKey(owner), used for comparisons
  note?: string;
  ownerSeq?: number;    // Sequence_Number of the latest accepted claim or assign for this Task
  resolveSeq?: number;
}
```

A Task has exactly one Owner at any time: `owner` is a single field that is overwritten, never a list. It is present if and only if `state` is `claimed` or `resolved`.

`deriveTaskView` is a pure fold over the Entries seen so far for one `Task_Id`: it starts `open`; an accepted `claim` targeting it moves it from `open` to `claimed` and sets the Owner to the claim's author; an accepted `assign` targeting it sets the state to `claimed` (from `open` or from `claimed`) and sets the Owner to the assign's `assignee`; the first accepted `resolve` moves it to `resolved`, records the `Closing_Note` and keeps the Owner that the Task had at the Sequence_Number of the Resolve_Update. The Owner is therefore the Handle of the latest accepted Claim_Update or Assign_Update (Requirements 25.1–25.3). Because this fold is pure and total over any prefix of the `Timeline`, it is reused unchanged by (a) the live `AppendQueue` to decide whether a new claim/resolve is legal, (b) the startup replay to rebuild state, and (c) the Data_File parser to detect the semantic `Malformed_Entry` cases in Requirement 15.6 (second claim, claim for a Task that already holds an assign, claim/resolve/assign on a non-Task, resolve by a Handle_Key that differs from the Owner at that point of the replay, resolve on an unclaimed Task, assign on a resolved Task). The fold takes no Manager input: whether an assign author was the Manager is not part of derived state.

### 4. Append Queue

```ts
type PendingAction =
  | { kind: 'post'; author: string; text: string; task: boolean }
  | { kind: 'claim'; author: string; target: number }
  | { kind: 'resolve'; author: string; target: number; note: string }
  | { kind: 'assign'; author: string; target: number; assignee: string };

// null when GHOST_LINE_MANAGER is not set. Created once at startup, immutable afterwards.
interface ManagerConfig { handle: string; key: string } // key = handleKey(handle)

class AppendQueue {
  constructor(deps: { store: TimelineStore; dataFile: DataFileWriter; hub: SseHub; manager: ManagerConfig | null });
  enqueue(action: PendingAction): Promise<ActionResult<Update>>;
}
```

Internally a promise chain (`this.tail = this.tail.then(() => runOne(action)))`) so actions execute strictly one at a time regardless of how many HTTP requests arrive concurrently. `runOne` re-derives the relevant `TaskView` from the **current** `TimelineStore` before deciding accept/reject, which is what gives Requirement 13's "lowest Sequence_Number wins" guarantee: the second of two concurrent claims is evaluated after the first has already been applied, so it sees `claimed` and is rejected.

**Assign decision order (Requirement 23.9).** For `{ kind: 'assign', author, target, assignee }` the queue evaluates the following checks in this order and returns the error of the first one that applies. The request body check (23.1) has already happened in the router.

| Order | Check | Error message states |
|---|---|---|
| 23.2 | `manager === null` | ASSIGN is disabled because no Manager is configured |
| 23.3 | `validateHandle(author)` fails | the Handle rules |
| 23.4 | `handleKey(author) !== manager.key` | only the Manager can assign, naming the Manager_Handle |
| 23.5 | `target` is not the `seq` of any Update | the Task_Id is unknown |
| 23.6 | the target Update is not a Post with `task: true` | the Update is not a Task |
| 23.7 | derived `state === 'resolved'` | the Task is already resolved |
| 23.8 | `validateHandle(assignee, 'Assignee')` fails | the Handle rules for the Assignee |

If every check passes, the queue assigns the next `Sequence_Number`, builds the `AssignUpdate` with the Assignee trimmed and whitespace-collapsed (letter case kept), appends and flushes the Entry, applies it to the `TimelineStore`, and broadcasts it. An assign to the Handle that already owns the Task is accepted and appends an Assign_Update (Requirement 22.4). The Manager comparison here is the only place the Manager is used; the Manager is not required to own the Task, and a Manager who is not the Owner cannot resolve it (Requirement 25.5).

A claim for a Task whose derived state is `claimed` is rejected with `already claimed by <Owner>` where `<Owner>` is the Owner at that moment, so a claim that loses to an assign names the Assignee (Requirement 25.8).

### 5. Data_File Serializer / Parser

```ts
function serializeEntry(update: Update): string; // one line, UTF-8, ends with exactly one "\n"
// Deliberately takes no Manager parameter: replay never compares an author with the Manager.
function parseDataFile(text: string): {
  entries: Update[];
  incompleteTail?: { lineNumber: number; byteLength: number };
} | { malformed: { lineNumber: number; reason: string } };
```

`parseDataFile` processes lines in order, applying `TimelineStore.deriveTaskView`-equivalent replay rules as it goes so that semantic violations are caught during the same pass as syntactic/schema ones.

Replay rules per Kind (a violation makes the line a `Malformed_Entry` that states the line number and the reason):

- `claim`: the target is an earlier Update with `task: true` and its replayed state is `open`. A second claim, or a claim for a Task that already holds an assign, therefore fails.
- `resolve`: the target is an earlier Task whose replayed state is `claimed`, and `handleKey(author)` equals the replayed Owner's key at that point (the latest claim or assign).
- `assign` (structural rules only, Requirement 24.1–24.3): the target is the `seq` of an earlier Update, that Update has `task: true`, the Task is not `resolved` at that point of the replay, and `assignee` passes `validateHandle`. A valid `assign` Entry sets the replayed state to `claimed` and the Owner to the Assignee (Requirement 24.6).
- `assign` is never checked against a Manager. The `author` of an `assign` Entry only has to pass the same Handle rules as the author of every Entry. A missing or different Manager never makes an `assign` Entry malformed (Requirement 24.4). It distinguishes the three outcomes required by Requirement 5: all-complete-and-valid, complete-with-a-skippable-`Incomplete_Tail`, or `Malformed_Entry` at or before some non-final line (which also covers a final line that is syntactically valid JSON but semantically invalid, per Requirement 5.15 — that is a `Malformed_Entry`, not an `Incomplete_Tail`).

Startup logic:

- First, `loadManagerConfig(process.env)` runs. An invalid `GHOST_LINE_MANAGER` exits before the Data_File is read (see component 9).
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
- `manager.ts` — on page load, requests `GET /api/manager` and keeps the result (`string | null`) in memory (Requirements 26.1, 26.2). The page shows the Manager_Handle when one is configured (Requirement 26.3). If the request fails, the client treats the Manager as not configured, so no ASSIGN control is shown, and repeats the request when the SSE stream reconnects. `isManager(currentHandle, manager)` compares with `handleKey`.
- `sse-client.ts` — wraps `EventSource`, tracks `Last_Seen_Number` in memory, detects sequence gaps and forces a reconnect with an explicit `since`, and drives the `Connection_Indicator` text (`connected` / `reconnecting`) from the `open`/`error` events (Requirements 3, 4).
- `timeline.ts` — a pure merge function `mergeUpdate(display: Update[], incoming: Update): Update[]` that inserts in `Sequence_Number` order and discards an already-present `Sequence_Number`; used both for live SSE events and for catch-up batches.
- `render.ts` — pure functions that turn an `Update` or a `TaskView` into DOM nodes/strings containing all the fields Requirements 1.9, 1.10, 16.5 and 17.1 require, and that decide which of CLAIM / RESOLVE+note / Owner-text / ASSIGN / nothing to show for a `TaskView` given the viewer's current Handle and the Manager configuration (Requirements 17.2–17.5, 26.4–26.7). It exposes:
  - `renderUpdateLine(update)`: the Timeline line, always with Sequence_Number and timestamp. The wording by Kind is `[TASK]` marker only on a Post_Update line whose Task flag is true, with no Task_State (Requirement 1.10); `<handle> CLAIMED #<id>`; `<handle> RESOLVED #<id>: <note>`; and `<manager> ASSIGNED #<id> to <assignee>`, where `<handle>` and `<manager>` are the author of the Update (Requirement 16.5).
  - `sortTasks(views)`: orders by Task_State `open`, `claimed`, `resolved`, then ascending Task_Id within one state (Requirement 17.11).
  - `summaryLine(views)`: `<n> total · <a> OPEN · <b> CLAIMED · <c> RESOLVED`, shown under the TASKS heading, which for an empty list reads `0 total · 0 OPEN · 0 CLAIMED · 0 RESOLVED` (Requirement 17.12).
  - `taskControls(view, viewerHandle, manager)`: CLAIM, RESOLVE with Closing_Note field, Owner text, and the Manager-only ASSIGN row. The ASSIGN row is the text `ASSIGN TO`, an Assignee field and an ASSIGN control, shown only when a Manager is configured, the state is `open` or `claimed`, and `handleKey(viewerHandle)` equals `handleKey(manager)` (Requirement 26.4). It is hidden for any other viewer and when no Manager is configured (Requirements 26.5, 26.6), and never shown for a `resolved` Task (Requirement 17.5). The ASSIGN control is disabled while the Assignee field is empty after trimming (Requirement 26.7).
- `app.ts` — wires the above to the two forms (post, and per-task claim/resolve/assign) and to fetch calls against `/api/*`. While an assign request is in progress the ASSIGN control is disabled (Requirement 26.8). After an accepted assign the Assignee field of that Task is cleared (Requirement 26.10). After a rejected assign the error appears in the labelled `ERROR` region of Requirement 17.9 and the typed Assignee is kept (Requirement 26.11). The ASSIGN control and Assignee field use touch targets of at least 44 px by 44 px (Requirement 26.9). The page notice about the trusted network also states that the Manager's name is not verified (Requirement 18.2).

### 9. Manager Configuration

```ts
// Reads GHOST_LINE_MANAGER once at startup.
function loadManagerConfig(env: NodeJS.ProcessEnv):
  { ok: true; manager: ManagerConfig | null } | { ok: false; error: string };
```

- Variable not set (`undefined`): `{ ok: true, manager: null }`. The server starts with ASSIGN disabled (Requirement 21.3).
- Variable set: `validateHandle(value, 'GHOST_LINE_MANAGER')`. A value that is empty after trimming (including the empty string), longer than 32 characters, or containing a control character returns `{ ok: false, error }`. The error names the variable and states the Handle rules, and `main.ts` prints it and exits with a non-zero status before reading the Data_File (Requirement 21.4).
- Valid value: `handle` is stored trimmed and whitespace-collapsed with the configured letter case, and `key = handleKey(handle)` (Requirements 21.5, 21.6).
- `main.ts` prints one startup line, either `Manager: <Manager_Handle>` or `No Manager configured, ASSIGN is disabled` (Requirement 21.2).
- The resulting `ManagerConfig | null` goes to two consumers only: the `AppendQueue` (accept path) and the `GET /api/manager` handler. The Data_File parser and loader do not receive it.

## Data Models

```ts
type Kind = 'post' | 'claim' | 'resolve' | 'assign';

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

interface AssignUpdate extends BaseUpdate {
  kind: 'assign';
  author: string;       // the Manager's Handle as typed when the assign was accepted
  target: number;       // Task_Id, an earlier Post_Update with task: true
  assignee: string;     // new Owner, 1-32 code points after trim, no control character
}

type Update = PostUpdate | ClaimUpdate | ResolveUpdate | AssignUpdate;
```

**Entry (on-disk, Requirement 6)**: one `Update` serialized by `JSON.stringify`, with keys `seq`, `kind`, `author`, plus `text`/`task` (post), `target` (claim), `target`/`note` (resolve), or `target`/`assignee` (assign), and `at`; followed by exactly one `\n`. The fields of an `assign` Entry are `seq`, `kind` (`assign`), `author`, `target`, `assignee` and `at` (Requirement 6.11). The Manager configuration is never written to the Data_File. No field is ever removed or added across versions without a migration note, since the parser must accept everything a historical server wrote.

**TaskView (derived, never persisted directly, Requirement 15)**: see `TimelineStore.TaskView` above. With ASSIGN, `owner` is the Handle of the latest accepted claim or assign, and a Task has exactly one Owner at every prefix of the Timeline (Requirement 25.2). Allowed transitions are `open` to `claimed` (claim or assign), `claimed` to `claimed` with a new Owner (assign), and `claimed` to `resolved` (Requirement 15.3). The TaskView is recomputed from the `Timeline`, both on the server and conceptually on the client after catch-up, so the two can be asserted equal in tests.

**ManagerConfig**: `{ handle, key } | null`, created from `GHOST_LINE_MANAGER` at startup and held in memory only. It is an input of the `AppendQueue` and of `GET /api/manager`, and not an input of the parser, serializer or `deriveTaskView`.

**Validation result**: `{ ok: true; value: T } | { ok: false; error: string }`, used uniformly by every validator and by the `AppendQueue`'s decision step, so every rejection path produces the same shape of answer back out through the HTTP layer.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Sequence Number Integrity

For any sequence of post, claim, resolve and assign actions (valid and invalid, with a Manager configured or not) submitted by any number of concurrent simulated submitters, the set of `Sequence_Number`s assigned to accepted actions is exactly `1..N` for the `N` accepted actions, with no duplicate and no gap, and rejected actions never consume a `Sequence_Number`, regardless of any `seq` field a submitter may have supplied.

**Validates: Requirements 2.1, 2.2, 2.3, 2.5, 2.7, 5.8, 7.1, 16.1, 20.1, 20.6**

### Property 2: Per-Submitter Ordering

For any simulated submitter that performs several actions one after receiving each prior acknowledgment, that submitter's actions appear in the `Timeline` in the same order the submitter received the acknowledgments.

**Validates: Requirements 2.6, 7.2**

### Property 3: Rejection Leaves State Unchanged

For any accepted `Timeline` prefix and any subsequent post, claim, resolve or assign action that is rejected for any reason (bad text/Handle/Task-flag/Closing_Note/Assignee, unknown or wrong-state Task_Id, ownership mismatch, no Manager configured, a submitter who is not the Manager, or a simulated write failure), the `Timeline`, the `Data_File` bytes and the next `Sequence_Number` after the attempt are identical to their values before the attempt, and no SSE event is produced.

**Validates: Requirements 1.8, 2.4, 5.2, 12.8, 13.6, 14.9, 19.6, 23.10, 27.5, 27.6**

### Property 4: Catch-Up Completeness and Ordering

For any `Timeline` of mixed post/claim/resolve/assign Updates and any requested `Last_Seen_Number` `k`, Catch_Up delivers exactly the Updates with `Sequence_Number` `k+1` through the current highest `N`, in ascending order, with content identical to the corresponding `Timeline` entries, and this holds even when new Updates are appended while Catch_Up is in progress and even when `k` exceeds `N` (in which case the server signals a full reset instead).

**Validates: Requirements 3.7, 4.1, 4.4, 4.5, 7.3, 16.4, 20.2, 20.6**

### Property 5: Client/Server Task-View Consistency

For any `Timeline` and any `Sequence_Number` `N` it has been caught up to, the `Task_State`, `Owner` and `Closing_Note` the Browser_Client derives for every Task from the Updates it has received equal the `Task_State`, `Owner` and `Closing_Note` the Ghost_Line_Server derives from the `Timeline` up to `N`.

**Validates: Requirements 15.5, 25.1**

### Property 6: Client Merge Confluence

For any set of Updates with distinct `Sequence_Number`s delivered to a Browser_Client in any order, with any of them possibly delivered more than once, the final displayed `Timeline` is the same ascending-by-`Sequence_Number`, duplicate-free list regardless of delivery order or repetition.

**Validates: Requirements 3.4, 3.6**

### Property 7: Restart Replay Determinism

For any sequence of accepted Updates written to the `Data_File`, restarting the Ghost_Line_Server and replaying the file produces a `Timeline` identical to the `Timeline` before the restart, derived `Task_State`/`Owner`/`Closing_Note` identical for every Task (including Tasks whose Owner was set or changed by an `assign` Entry), and a next `Sequence_Number` that continues the series from `N+1`. Replay takes no Manager input.

**Validates: Requirements 5.3, 5.4, 7.4, 15.4, 19.7, 24.6, 28.7**

### Property 8: Incomplete Tail Recovery

For any valid sequence of Entries and any truncation of the `Data_File` at a byte offset strictly inside the final Entry (of any Kind, including `assign`), startup succeeds, skips the `Incomplete_Tail` with a warning naming its line number and byte count, loads exactly the preceding complete Entries with their `Sequence_Number`s intact and no byte of any preceding Entry altered, assigns the next Update the `Sequence_Number` following the last complete Entry, and subsequent accepted Updates continue the series with no gap or duplicate such that the `Data_File` afterward parses to the preceding complete Entries followed by the new ones.

**Validates: Requirements 5.9, 5.10, 5.11, 5.12, 7.5, 7.6, 16.6, 20.3, 20.6**

### Property 9: Malformed Entry Rejection

For any valid sequence of at least two Entries (of any Kind) and any corruption of a non-final Entry that makes it a `Malformed_Entry` — unparsable JSON, a schema violation, a broken `Sequence_Number` series, or a semantic violation during replay such as a second `Claim_Update` for one Task, a `Claim_Update`/`Resolve_Update` targeting a non-Task, a `Resolve_Update` whose Handle_Key differs from the Owner at that point of the replay, a `Resolve_Update` on an unclaimed Task, a `Claim_Update` for a Task that already holds an `Assign_Update`, or, for an `assign` Entry, a structural violation only (target is a resolved Task, the target is unknown or not a Task, or the `assignee` fails the Handle rules) — startup exits with a non-zero status and an error naming the offending line and reason, and the `Data_File` bytes remain byte-for-byte identical to the bytes before the startup attempt.

The generated corruptions of `assign` Entries never change the author of an `assign` Entry to a non-Manager, because replay never compares an author with a Manager, so such a change is not a corruption.

**Validates: Requirements 5.13, 5.14, 5.15, 6.6, 7.7, 15.6, 20.4, 20.6, 24.1, 24.2, 24.3, 24.5**

### Property 10: Serialization Round Trip

For any valid sequence of Updates of any Kind (`post`, `claim`, `resolve` and `assign`) — including text, Handles and Assignees containing quotation marks, backslashes, newlines, tabs, non-ASCII characters, emoji, and the characters U+2028/U+2029 — serializing the sequence to `Data_File` text and parsing that text back produces a sequence of Updates equal to the original, and serializing the parsed sequence again produces text byte-identical to the first serialization.

**Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5, 6.7, 6.8, 6.9, 6.10, 6.11, 20.5, 20.6**

### Property 11: Field Length and Content Validation

For any candidate value of update text, Handle, Assignee, Manager_Handle (the value of `GHOST_LINE_MANAGER`) or Closing_Note, the value is accepted if and only if, after trimming, its length in Unicode code points is within the field's bound (1–500 for text, 1–32 for Handle, Assignee and Manager_Handle, 1–280 for Closing_Note) and, for Handle, Assignee and Manager_Handle, it contains no control character; a rejected value produces an error message naming that field's rule.

**Validates: Requirements 1.4, 1.5, 1.6, 12.7, 14.4, 21.4, 23.3, 23.8**

### Property 12: Handle_Key Normalization Idempotence

For any Handle string, computing its `Handle_Key` twice in a row (once directly, once by first storing/trimming/collapsing the Handle and computing the key again) yields the same result, and the stored/displayed Handle always equals the input trimmed and whitespace-collapsed with its original letter case preserved.

**Validates: Requirements 11.6, 21.6, 22.5**

### Property 13: Handle_Key Equivalence

For any two Handle strings that differ only in leading/trailing whitespace, internal whitespace run length, Unicode NFC-equivalent representation, or letter case, their `Handle_Key`s are equal, and the Ghost_Line_Server treats the two Handles as the same person for every ownership check; for any two Handles whose trimmed-collapsed-normalized-lower-cased forms differ, their `Handle_Key`s are not equal.

**Validates: Requirements 11.5, 11.7, 21.5**

### Property 14: Claim Decision Correctness and Single Ownership

For any `Timeline` and any claim action, the claim is accepted if and only if its `Task_Id` identifies a Task whose current `Task_State` is `open`; among any set of claims submitted concurrently for the same open Task, exactly the one that is assigned the lowest `Sequence_Number` is accepted and every other is rejected with a message naming the resulting Owner; consequently, across any generated scenario that may include assigns, every Task has at most one accepted `Claim_Update`, no `Claim_Update` for a Task that holds an `Assign_Update`, exactly one Owner at every prefix of the `Timeline` once it is claimed, and that Owner equals the Handle of the latest accepted `Claim_Update` or `Assign_Update` for the Task (the Assignee for an assign).

**Validates: Requirements 12.1, 12.2, 12.4, 12.5, 12.6, 13.1, 13.2, 13.3, 13.4, 13.5, 14.10, 19.1, 19.2, 19.3, 19.4, 19.5, 25.1, 25.2, 28.1, 28.2, 28.4**

### Property 15: Resolve Decision Correctness

For any `Timeline` and any resolve action, the resolve is accepted if and only if its `Task_Id` identifies a Task whose current `Task_State` is `claimed`, the `Handle_Key` of the submitting Handle equals the `Handle_Key` of the Owner at that point (the latest claim or assign, so a previous Owner is rejected after a re-assignment and a Manager who is not the Owner is rejected), and the Closing_Note is valid per Property 11; otherwise the resolve is rejected with a message stating which condition failed (not claimed, already resolved, wrong owner naming the Owner, unknown Task_Id, not a Task, or invalid Closing_Note).

**Validates: Requirements 14.1, 14.2, 14.5, 14.6, 14.7, 14.8, 19.5, 25.3, 25.4, 25.5, 28.5**

### Property 16: Task State Transition Legality

For any `Timeline`, the derived `Task_State` of every Task, read at every prefix of the `Timeline` in order, only ever takes the sequence of values `open`, optionally then `claimed` (reached by a claim or an assign, and repeated with a new Owner by each later assign), optionally then `resolved` — never skipping, moving backwards, leaving `resolved`, or reaching a state through any other path — and is derived solely from the Entries in the `Data_File`, never from a separately stored value.

**Validates: Requirements 14.10, 15.1, 15.3, 22.2, 22.3**

### Property 17: Rendering Completeness

For any Update of any Kind, the Browser_Client's rendered representation contains that Update's `Sequence_Number`, Handle, timestamp, and Kind-specific fields in the exact wording `<handle> CLAIMED #<id>`, `<handle> RESOLVED #<id>: <note>` and `<manager> ASSIGNED #<id> to <assignee>` (where the first name is the author of the Update); a post line contains its text and the `[TASK]` marker if and only if the post is a Task, and no line contains a `Task_State`; and for any `TaskView`, the rendered task-list row contains the `Task_Id`, text, posting Handle, `Task_State`, Owner when present, and Closing_Note when present.

**Validates: Requirements 1.9, 1.10, 3.3, 16.3, 16.5, 17.1**

### Property 18: Task Control Visibility

For any `TaskView`, any viewer Handle and any Manager configuration (a Manager_Handle or none), the rendered controls show CLAIM if and only if the Task's state is `open` and the viewer's Handle is non-empty after trimming; show RESOLVE and a Closing_Note field if and only if the state is `claimed` and the viewer's `Handle_Key` equals the Owner's `Handle_Key`; show the Owner as text with no RESOLVE control if and only if the state is `claimed` and the viewer's `Handle_Key` differs from the Owner's; and show none of CLAIM, RESOLVE and ASSIGN if and only if the state is `resolved`. The Manager-only row (the text `ASSIGN TO`, an Assignee field and an ASSIGN control) is shown if and only if a Manager is configured, the state is `open` or `claimed`, and the viewer's `Handle_Key` equals the Manager_Handle's `Handle_Key`; its ASSIGN control is disabled if and only if the Assignee field is empty after trimming.

**Validates: Requirements 11.3, 17.2, 17.3, 17.4, 17.5, 26.4, 26.5, 26.6, 26.7**

### Property 19: Only the Manager Can Assign

For any `Timeline` prefix, any Manager configuration (a Manager_Handle, or none) and any assign action submitted through the `AppendQueue`, including Handles that differ from the Manager_Handle only in letter case and surrounding whitespace, the assign is accepted if and only if a Manager is configured, the submitting `Handle_Key` equals the Manager's `Handle_Key`, the target is a Task whose `Task_State` is `open` or `claimed`, and the Assignee passes the Handle rules. Consequently every accepted `Assign_Update` has an author whose `Handle_Key` equals the `Handle_Key` of the Manager configured at the time of acceptance, and when no Manager is configured every assign is rejected with the "ASSIGN is disabled" message. When several rejection conditions hold for one assign, the error is the one of the first applicable check in the order of Requirement 23.9. The check is made only at acceptance: it takes the Manager configured for the running process and is never applied to Entries read from the Data_File.

**Validates: Requirements 21.3, 21.5, 22.1, 23.2, 23.3, 23.4, 23.5, 23.6, 23.7, 23.8, 23.9, 27.1, 27.2, 27.3, 27.6**

### Property 20: Owner After Assign and Sequence-Order Resolution

For any generated sequence of post, claim, resolve and assign actions from several Handles submitted in any interleaving, including concurrent claims and assigns for the same Task, the Owner that the `Timeline` derives for every claimed or resolved Task equals the Owner obtained by replaying only the accepted actions in ascending `Sequence_Number` order (the Handle of the latest accepted claim or assign for the Task). After every accepted assign, the target Task's `Task_State` is `claimed` and its Owner equals the Assignee, including when the Assignee already owned the Task. When a claim and an assign for the same open Task are submitted concurrently, the lower `Sequence_Number` decides the outcome: if the claim is lower, both are accepted and the Owner is the Assignee; if the assign is lower, the assign is accepted and the claim is rejected with `already claimed by <Owner>` naming the Assignee. After a re-assignment, a resolve from a Handle whose `Handle_Key` equals the new Owner's is the only resolve that can be accepted.

**Validates: Requirements 13.2, 22.2, 22.3, 22.4, 25.1, 25.2, 25.3, 25.4, 25.5, 25.6, 25.7, 25.8, 27.4, 28.2, 28.3, 28.4, 28.5, 28.6**

### Property 21: Replay Is Independent of the Manager

For any valid Data_File that contains `assign` Entries (together with post, claim and resolve Entries), and for each of the startup configurations "no Manager configured", "a Manager_Handle that differs from the author of every `assign` Entry", and "a Manager_Handle equal to those authors", startup succeeds, the loaded `Timeline` equals the generated Timeline, the `Task_State`, Owner and `Closing_Note` of every Task equal the values derived from the generated Entries, and the next accepted Update receives `Sequence_Number` `N+1`. A new assign accepted after that startup is checked against the Manager of that startup configuration only.

**Validates: Requirements 21.7, 24.4, 24.6, 27.7, 28.7**

### Property 22: Task List Order and Summary Line

For any set of `TaskView`s, `sortTasks` returns every Task exactly once, ordered by `Task_State` in the order `open`, `claimed`, `resolved`, and by ascending `Task_Id` within one `Task_State`; and `summaryLine` returns the text `<n> total · <a> OPEN · <b> CLAIMED · <c> RESOLVED` where `n` is the number of Tasks and `a`, `b` and `c` are the numbers of Tasks in the states `open`, `claimed` and `resolved` (so `n = a + b + c`, and the empty set yields `0 total · 0 OPEN · 0 CLAIMED · 0 RESOLVED`). Both results change whenever a Task changes `Task_State`, without any input other than the current `TaskView`s.

**Validates: Requirements 17.11, 17.12**

## Error Handling

All rejections share one shape end to end: the `AppendQueue`'s decision step returns `{ ok: false, error: string }`; the HTTP router responds with a `4xx` status and `{ "error": string }`; the Browser_Client displays `error` in a labelled, high-contrast region (Requirement 17.9) and leaves the relevant input intact (Requirement 1.12). No partial state is ever produced: validation runs entirely before any file write, and the file write is flushed before the in-memory `Timeline`, the `Sequence_Number` counter, or the SSE broadcast are touched, so a late failure (e.g., disk full) cannot leave the three in disagreement.

| Failure | Server behavior | Client behavior |
|---|---|---|
| Invalid text/Handle/Task-flag/Closing_Note | Reject, name the rule, no state change | Show error, keep typed text (Req 1.12) |
| Oversize/non-JSON body | Reject at the HTTP layer before validation | Show error |
| Unknown/non-Task `target` | Reject, name the Task_Id or "not a Task" | Show error |
| Claim on claimed/resolved Task | Reject naming the Owner / "already resolved" | Show `already claimed by <Owner>` or similar, visible until dismissed (Req 13.8) |
| Resolve by non-Owner, including the Manager when not the Owner and a previous Owner after re-assignment | Reject naming the Owner (Req 14.5, 25.5) | Show error |
| Assign with oversize/non-JSON body | Reject at the HTTP layer, state the cause (Req 23.1) | Show error in the `ERROR` region, keep typed Assignee |
| Assign when `GHOST_LINE_MANAGER` is unset | Reject: ASSIGN is disabled because no Manager is configured (Req 23.2) | Normally unreachable, because no ASSIGN control is shown; show error if a stale page submits |
| Assign with an invalid submitting Handle | Reject, state the Handle rules (Req 23.3) | Show error |
| Assign by a Handle that is not the Manager | Reject: only the Manager can assign, naming the Manager_Handle (Req 23.4) | Show error |
| Assign with unknown, non-Task or resolved target | Reject: unknown Task_Id, not a Task, or already resolved (Req 23.5–23.7) | Show error |
| Assign with an invalid Assignee | Reject, state the Handle rules for the Assignee (Req 23.8) | Show error, keep typed Assignee (Req 26.11) |
| Assign with several violations | Reject with the error of the first applicable check in the order of Req 23.9 | Show error |
| Claim that loses to an assign | Reject `already claimed by <Assignee>` (Req 25.8) | Show error naming the Assignee |
| Any rejected assign | Timeline, Data_File, Sequence_Number unchanged, no SSE event (Req 23.10) | Disable control only while the request is in progress (Req 26.8) |
| `GET /api/manager` fails in the browser | N/A | Treat as no Manager, show no ASSIGN control, retry on SSE reconnect |
| `Data_File` append/flush failure | Reject with error, no SSE, seq unchanged | Show generic server error |
| Startup: trailing `Incomplete_Tail` | Log warning with line/byte count, truncate tail bytes, continue | N/A (server not yet serving) |
| Startup: `Malformed_Entry` (syntactic or semantic) anywhere but a skippable tail | Print error with line/reason, exit non-zero, file untouched | N/A |
| Startup: `assign` Entry that is structurally invalid (resolved target, unknown or non-Task target, invalid `assignee`) | Treated as a `Malformed_Entry`: error with line/reason, exit non-zero, file untouched (Req 24.1–24.3, 24.5) | N/A |
| Startup: valid `assign` Entry and no Manager, or a different Manager | Load normally. The author is never compared with the Manager at replay (Req 24.4) | N/A |
| Startup: `GHOST_LINE_MANAGER` set to an empty, over-long or control-character value | Print error naming the variable and the Handle rules, exit non-zero before the Data_File is read (Req 21.4) | N/A |
| Startup: `GHOST_LINE_MANAGER` unset | Start, print that no Manager is configured and ASSIGN is disabled (Req 21.2, 21.3) | No ASSIGN control |
| Configured port already in use | Exit non-zero naming the port (Req 9.7) | N/A |
| SSE stream drops | Release stream resources server-side (Req 3.8) | `Connection_Indicator` → `reconnecting` within 2s, auto-retry ≤5s (Req 4.7–4.8) |
| Client's `Last_Seen_Number` exceeds server's highest `Sequence_Number` | Send `reset` SSE event instead of catch-up | Discard displayed Timeline, re-request Catch_Up from 0 (Req 4.5) |

## Testing Strategy

**Dual approach.** Property-based tests (fast-check, ≥100 runs each) validate the universal rules in the Correctness Properties section above; example-based unit and integration tests cover concrete scenarios, UI state transitions, timing-based behavior, and facts about the fixed set of shipped files that are not meaningfully randomizable.

**Why PBT applies here.** The server's core — validation, the `AppendQueue`'s accept/reject decision, the serializer/parser, and `Task_State` derivation — is pure, input-driven logic with a large input space (arbitrary text/Handles/interleavings/corruptions) and clear universal invariants (gapless sequencing, round-trip identity, at-most-one-owner). That is exactly the profile property-based testing is suited to, and the requirements document explicitly mandates fast-check suites for it (Requirements 7, 19, 20, 27, 28).

**What stays example-based / integration / smoke, and why**: real SSE timing (keep-alive interval, 2-second delivery budget, reconnect backoff) is timer-driven and not meaningfully varied by input, so 1–3 timed integration tests are used instead of 100 iterations (Req 3.2, 3.5, 4.6–4.8, 12.3, 14.3, 17.6). Visual/layout facts (contrast ratio, touch-target size, 320px no-scroll, font stack, "no UI framework") are fixed-palette/fixed-markup checks, covered by a handful of example tests or, for actual pixel layout, left to manual/visual-regression review rather than unit tests (Req 10.1–10.7, 17.8–17.10). Deployment, README content, and `0.0.0.0`/port/env-var configuration are one-shot smoke or example checks, not properties (Req 5.5–5.6, 8.1–8.3, 8.5, 9.1–9.7, 18.1–18.5). The offline-assets scan (Req 8.4) runs once over the actual build output, enumerating a finite file set rather than generating inputs.

**Property test implementation notes**:

- Library: `fast-check`, run under Node's built-in test runner (`node --test`), each `fc.assert` configured with `{ numRuns: 100 }` or higher.
- Each test is tagged with a comment referencing its design property, format **Feature: ghost-line, Property {number}: {property title}**.
- Each correctness property above (Properties 1–22) is implemented as a single property-based test with at least 100 runs, tagged **Feature: ghost-line, Property N: {title}**; the simulated-concurrency properties (1, 2, 3, 4, 7, 8, 9, 14, 19, 20, 21) drive the pure `AppendQueue`/`TimelineStore`/parser logic directly in memory (constructing interleavings explicitly rather than relying on real network races) so iteration is fast, with a smaller number of true end-to-end HTTP/SSE/file-system integration tests confirming the adapters wire up correctly.
- Generators reused across properties: arbitrary valid/invalid Handle, Assignee, text, and Closing_Note strings (including the Unicode edge cases of Property 10); arbitrary interleavings of post/claim/resolve/assign actions across several simulated Handles including case/whitespace variants of the same identity and of the Manager_Handle; arbitrary truncation/corruption of a serialized `Data_File`.
- Milestone 3 generators and rules: a `ManagerConfig | null` generator (including no Manager) that is passed to the `AppendQueue` constructor, and a generator for valid Data_Files that contain `assign` Entries. Corruption generators for `assign` Entries are structural only (resolved target, unknown or non-Task target, invalid Assignee) and never change the author to a non-Manager (Requirement 20.6). Properties 19 and 20 use the Manager of the queue under test, and Property 21 loads the generated Data_File through the real loader with three Manager configurations (none, different, equal). Property 20 computes its expected Owners with a small model that replays the accepted actions in ascending `Sequence_Number` order, which is independent of `deriveTaskView`.
- Property 22 runs on the pure `sortTasks` and `summaryLine` functions of `render.ts`, so it needs no DOM.

**Milestone 3 example and smoke tests**: `GHOST_LINE_MANAGER` unset, valid, and invalid (empty, 33 characters, control character) at startup, including the printed startup line and the non-zero exit before the Data_File is read (Req 21.2–21.4); `GET /api/manager` returns the Handle or `null` (Req 26.1); the browser requests the Manager configuration on page load (Req 26.2) and shows the Manager_Handle (Req 26.3); one end-to-end `POST /api/assigns` over real HTTP and SSE with the 2-second delivery budget (Req 22.6); the 44 px touch targets of the ASSIGN control and Assignee field, clearing the Assignee after an accepted assign, and keeping it after a rejected one (Req 26.8–26.11); the page notice and README statements about the unverified Manager and about changed or removed `GHOST_LINE_MANAGER` (Req 18.2, 18.6, 21.7).

**Unit tests** (kept deliberately few, per-field/per-branch examples, not exhaustive): empty Data_File at startup creates one; env var override of the Data_File path; a concrete two-browser SSE delivery; the specific UI copy for each rejection message; the specific 44px/16px/7:1 CSS facts; the README content checks.
