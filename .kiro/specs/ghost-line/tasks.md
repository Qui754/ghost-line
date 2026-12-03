# Implementation Plan: Ghost Line

## Overview

Ghost Line is implemented in TypeScript on Node.js (the language used by design.md), with `fast-check` and the built-in `node --test` runner for tests. Milestone 1 tasks come first and are ordered so that the first checkpoint (task 10) is a runnable server: two browsers see a POST live over SSE, and the history survives a restart. The remaining Milestone 1 items (terminal styling, offline-asset test, deployment config) follow that checkpoint, then a Milestone 1 completion checkpoint (task 14). Milestone 2 (Requirements 11 to 20) starts only after that.

Milestone 3 (Requirements 21 to 28) starts only after Milestone 2 is complete. It adds the Manager identity read from `GHOST_LINE_MANAGER`, the ASSIGN action (`AssignUpdate`, `POST /api/assigns`, `GET /api/manager`), structural-only replay of `assign` Entries (replay never takes a Manager input and never compares an author with the Manager), single ownership after re-assignment, the Manager's ASSIGN controls, the corrected Timeline line wording, the sorted task list with its Summary_Line, and the README statements. The Manager check happens only when a new assign is accepted.

Property tests for Properties 1, 3, 7, 8, 10 and 14 are required. They are written for posts in Milestone 1 and extended to claim and resolve in Milestone 2. In Milestone 3 the required property tests also cover ASSIGN: Properties 1, 3, 7, 8, 10 and 14 are extended to `assign` Entries and actions, and the new Properties 19 (only the Manager can assign) and 20 (the Owner after ASSIGN is the Assignee) are required. All other property tests are optional, including the Milestone 3 extensions of Properties 4, 9, 15, 16, 17 (kept valid by a required test update), 18 and the new Properties 21 and 22.

## Tasks

### Milestone 1

- [x] 1. [Milestone 1] Project setup
  - [x] 1.1 Initialize the Node.js and TypeScript project skeleton
    - Create `package.json` (Node LTS, ES modules), `tsconfig.json` for the server (`src/server`, `src/shared` to `dist`) and for the browser client (`src/client`, `src/shared` to `dist/public`), and the folders `src/server`, `src/client`, `src/shared`, `public`, `test`
    - Add dev dependencies `typescript`, `@types/node` and `fast-check`; add a `build` script that runs `tsc` for both configs and copies `public/` assets into `dist/public`
    - Add `data/` to `.gitignore`
    - Verify: `npm run build` succeeds on empty entry files
    - _Requirements: 9.4, 10.6_

  - [x] 1.2 Add the test harness
    - Add a `test` script that builds and runs `node --test` on `dist/test`
    - Add `test/smoke.test.ts` with one passing test and one `fc.assert` call with `numRuns: 100`
    - Verify: `npm test` passes
    - _Requirements: 7.8, 19.8_

- [x] 2. [Milestone 1] Shared types and validation
  - [x] 2.1 Define the Update data types
    - In `src/shared/types.ts`, define `Kind`, `BaseUpdate`, `PostUpdate`, `ClaimUpdate`, `ResolveUpdate`, the `Update` union, and the `ActionResult` and validation result shapes from design.md
    - Verify: `npm run build` succeeds
    - _Requirements: 6.2, 6.3, 6.4_

  - [x] 2.2 Implement field validators for Handle, text and Task flag
    - In `src/shared/validation.ts`, implement `validateHandle` (trim, collapse whitespace runs, 1 to 32 code points, no control characters, preserve case), `validateText` (trim, 1 to 500 code points) and `validateTaskFlag` (absent means false, only boolean accepted)
    - Each rejection returns an error naming the violated rule
    - Verify: a few example checks in the build pass type checking and a quick `node` call returns the expected results
    - _Requirements: 1.3, 1.4, 1.5, 1.6, 11.6_

  - [ ]* 2.3 Write property test for Field Length and Content Validation
    - File: `test/validation.property.test.ts`
    - **Property 11: Field Length and Content Validation**
    - Cover text and Handle here; the Closing_Note is added in task 18.2
    - **Validates: Requirements 1.4, 1.5, 1.6**

- [x] 3. [Milestone 1] Data file serialization and parsing
  - [x] 3.1 Implement `serializeEntry`
    - In `src/server/data-file.ts`, serialize one Update of any Kind as a single-line JSON object with the exact field sets of Requirements 6.2 to 6.4, ending in exactly one `\n`, and containing no raw newline, U+2028 or U+2029 inside the line
    - Verify: `npm run build` succeeds and a quick call on a post, a claim and a resolve produces one line each
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.10_

  - [x] 3.2 Implement line-level Entry parsing and schema validation
    - In `src/server/data-file.ts`, add `parseEntry(line)` that parses JSON and validates the field set and field types for each Kind (including a positive integer `seq`, ISO 8601 `at`, and the Handle and text rules)
    - Return an error with the reason on failure
    - Verify: `npm run build` succeeds; parsing the output of `serializeEntry` returns the same Update
    - _Requirements: 6.5, 6.6, 5.15_

  - [x] 3.3 Implement `parseDataFile` with Incomplete_Tail detection
    - In `src/server/data-file.ts`, parse the whole file text into Updates in file order
    - Enforce the consecutive `seq` series starting at 1
    - Report a final line that lacks a newline or does not parse as JSON as an `incompleteTail` with line number and byte length
    - Report any other bad line, including a final line that ends in a newline, parses as JSON and fails Entry validation, as `malformed` with line number and reason
    - Semantic claim and resolve rules are added in task 19.1
    - Verify: `npm run build` succeeds
    - _Requirements: 5.9, 5.13, 5.15, 6.5, 6.6, 6.7_

  - [x] 3.4 Write property test for Serialization Round Trip
    - File: `test/round-trip.property.test.ts`; at least 100 runs
    - **Property 10: Serialization Round Trip**
    - Generate post sequences and single Entries of every Kind, including text and Handles with quotation marks, backslashes, newlines, tabs, non-ASCII characters, emoji, U+2028 and U+2029
    - Check parse(serialize(x)) equals x and that re-serializing gives identical text
    - Task 20.1 extends this to whole valid sequences with claims and resolves
    - **Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5, 6.7, 6.8, 6.9, 6.10**

  - [ ]* 3.5 Write unit tests for parser edge cases
    - File: `test/data-file.test.ts`
    - Cover: Incomplete_Tail without newline, Incomplete_Tail with unparsable JSON, final line with newline that fails validation (Malformed_Entry), broken `seq` series, empty file
    - _Requirements: 5.9, 5.13, 5.15, 6.6, 6.7_

- [x] 4. [Milestone 1] Data file I/O
  - [x] 4.1 Implement the append writer with flush
    - In `src/server/data-file-io.ts`, implement `DataFileWriter.append(update)` that opens the file in append mode, writes `serializeEntry` output, and `fsync`s before resolving; failures reject the promise
    - Define a small `EntryWriter` interface so tests can inject a failing writer
    - Verify: `npm run build` succeeds
    - _Requirements: 5.1, 5.7_

  - [x] 4.2 Implement the startup loader
    - In `src/server/data-file-io.ts`, implement `loadDataFile(path)` that creates the file (and parent folder) when missing, reads it, calls `parseDataFile` and returns the entries plus any Incomplete_Tail
    - Add `resolveDataFilePath(env)` that reads `GHOST_LINE_DATA_FILE` and defaults to `data/ghost-line.jsonl`
    - Verify: `npm run build` succeeds
    - _Requirements: 5.3, 5.5, 5.6_

  - [x] 4.3 Add Incomplete_Tail truncation and Malformed_Entry failure to the loader
    - In `src/server/data-file-io.ts`, when an Incomplete_Tail is returned, log a warning naming the line number and byte count and truncate the file to the last complete newline boundary, changing no earlier byte
    - When a Malformed_Entry is returned, throw a `StartupError` carrying line number and reason, and perform no write to the file
    - Verify: `npm run build` succeeds
    - _Requirements: 5.9, 5.10, 5.11, 5.12, 5.13, 5.14_

  - [ ]* 4.4 Write property test for Malformed Entry Rejection
    - File: `test/malformed.property.test.ts`
    - **Property 9: Malformed Entry Rejection**
    - Cover unparsable JSON, schema violations and broken `seq` series in a non-final Entry; semantic cases are added in task 19.2
    - **Validates: Requirements 5.13, 5.14, 5.15, 6.6, 7.7**

  - [ ]* 4.5 Write unit tests for loader configuration
    - File: `test/data-file-io.test.ts`
    - Cover: missing file is created, `GHOST_LINE_DATA_FILE` override, default path
    - _Requirements: 5.5, 5.6_

- [x] 5. [Milestone 1] Timeline store and append queue
  - [x] 5.1 Implement `TimelineStore`
    - In `src/server/timeline-store.ts`, hold the ascending entries array and `nextSeq`; implement `append`, `current` and `since(k)` (Updates with `seq` greater than `k`)
    - Never modify an Update after it is stored
    - Verify: `npm run build` succeeds
    - _Requirements: 2.1, 2.2, 2.5, 5.4_

  - [x] 5.2 Implement `AppendQueue` for post actions
    - In `src/server/append-queue.ts`, implement `enqueue({kind:'post', ...})` as a promise-chain critical section that validates, assigns `seq` only after the injected `EntryWriter` confirms the flush, then updates the store and calls an injected `onAccepted` listener, then returns the Update
    - Ignore any client-supplied `seq`
    - On any rejection or write failure, leave the store, the next `seq` and the listener untouched, and return `{ ok: false, error }`
    - Verify: `npm run build` succeeds
    - _Requirements: 1.1, 1.2, 1.3, 1.8, 2.3, 2.4, 2.6, 2.7, 5.1, 5.2, 5.8_

  - [x] 5.3 Write property test for Sequence Number Integrity
    - File: `test/sequence.property.test.ts`; at least 100 runs; in-memory writer
    - **Property 1: Sequence Number Integrity**
    - Submit generated valid and invalid posts concurrently from several simulated submitters; check the accepted `seq` set is exactly 1..N with no duplicate or gap, rejected posts consume nothing, and supplied `seq` values are ignored
    - Task 20.2 extends this to claims and resolves
    - **Validates: Requirements 2.1, 2.2, 2.3, 2.5, 2.7, 5.8, 7.1**

  - [x] 5.4 Write property test for Rejection Leaves State Unchanged
    - File: `test/rejection.property.test.ts`; at least 100 runs
    - **Property 3: Rejection Leaves State Unchanged**
    - For generated invalid posts and for a simulated write failure, check the Timeline, the written bytes, the next `seq` and the `onAccepted` call count are identical before and after
    - Task 20.3 extends this to claims and resolves
    - **Validates: Requirements 1.8, 2.4, 5.2**

  - [ ]* 5.5 Write property test for Per-Submitter Ordering
    - File: `test/ordering.property.test.ts`
    - **Property 2: Per-Submitter Ordering**
    - **Validates: Requirements 2.6, 7.2**

  - [x] 5.6 Implement the core bootstrap
    - In `src/server/core.ts`, implement `createCore({ dataFilePath })` that runs `loadDataFile`, fills the `TimelineStore`, sets `nextSeq` to N+1, and builds the `DataFileWriter` and `AppendQueue`
    - Expose `store`, `queue` and a `setOnAccepted(listener)` hook
    - Verify: `npm run build` succeeds
    - _Requirements: 5.3, 5.4, 5.12_

  - [x] 5.7 Write property test for Restart Replay Determinism
    - File: `test/restart.property.test.ts`; at least 100 runs; temp data file
    - **Property 7: Restart Replay Determinism**
    - Run a generated sequence of posts, rebuild the core with `createCore` on the same file, and check the Timeline is identical and the next accepted post gets `N+1`
    - Task 20.4 extends this to Task_State, Owner and Closing_Note
    - **Validates: Requirements 5.3, 5.4, 7.4**

  - [x] 5.8 Write property test for Incomplete Tail Recovery
    - File: `test/tail.property.test.ts`; at least 100 runs; temp data file
    - **Property 8: Incomplete Tail Recovery**
    - Truncate a generated valid file at a byte offset strictly inside its last Entry; check startup succeeds with a warning naming line and byte count, loads exactly the preceding Entries, leaves their bytes unchanged, and that later posts continue the series and the file parses back to the preceding Entries plus the new ones
    - Task 20.5 extends this to claim and resolve Entries
    - **Validates: Requirements 5.9, 5.10, 5.11, 5.12, 7.5, 7.6**

- [x] 6. [Milestone 1] HTTP server and POST endpoint
  - [x] 6.1 Implement the bounded JSON body reader
    - In `src/server/body.ts`, read a request body with a 4096-byte cap (abort reading once exceeded) and parse JSON; return an error naming the cause for oversize and for invalid JSON
    - Verify: `npm run build` succeeds
    - _Requirements: 1.7_

  - [x] 6.2 Implement the router with `POST /api/posts`
    - In `src/server/router.ts`, create the `http.Server` request handler with method and path dispatch
    - `POST /api/posts` reads the body, calls `AppendQueue.enqueue` and responds `200` with the Update, or `4xx` with `{ "error": string }`
    - Unknown routes return `404`
    - Verify: `npm run build` succeeds
    - _Requirements: 1.1, 1.2, 1.3, 1.7, 1.8_

  - [ ]* 6.3 Write integration test for `POST /api/posts`
    - File: `test/http-posts.test.ts`; real HTTP on an ephemeral port with a temp data file
    - Cover: accepted post returns `seq`, oversize body, invalid JSON, invalid text, invalid Task flag
    - _Requirements: 1.1, 1.4, 1.5, 1.6, 1.7_

- [x] 7. [Milestone 1] Live delivery over SSE
  - [x] 7.1 Implement `SseHub` stream registration and catch-up
    - In `src/server/sse-hub.ts`, implement `addStream(res, sinceSeq)` that writes SSE headers, `retry: 3000`, then all Updates with `seq` greater than `sinceSeq` in ascending order, and registers the stream in the same synchronous step so no Update can be missed or duplicated
    - Write each event as `id: <seq>` plus `data: <json>`
    - If `sinceSeq` is greater than the highest `seq`, send a `reset` event instead of catch-up data
    - Verify: `npm run build` succeeds
    - _Requirements: 3.3, 4.1, 4.4, 4.5, 4.8_

  - [x] 7.2 Add broadcast, keep-alive and stream cleanup
    - In `src/server/sse-hub.ts`, implement `broadcast(update)` to every open stream, a `:keep-alive` comment every 15 seconds or less on idle streams, and `removeStream` on `close` that clears the stream's timers and listeners
    - Verify: `npm run build` succeeds
    - _Requirements: 3.2, 3.5, 3.8_

  - [x] 7.3 Add `GET /api/events` and wire broadcast to accepted Updates
    - In `src/server/router.ts`, add `GET /api/events` reading `?since=` or the `Last-Event-ID` header (default 0)
    - In `src/server/core.ts` call `setOnAccepted(update => hub.broadcast(update))` so broadcast happens only after the flush
    - Verify: `npm run build` succeeds
    - _Requirements: 3.1, 3.2, 4.1, 5.1_

  - [ ]* 7.4 Write property test for Catch-Up Completeness and Ordering
    - File: `test/catchup.property.test.ts`
    - **Property 4: Catch-Up Completeness and Ordering**
    - Use a fake response object; include Updates appended during catch-up and `k` greater than `N`
    - **Validates: Requirements 3.7, 4.1, 4.4, 4.5, 7.3**

  - [ ]* 7.5 Write integration test for SSE delivery
    - File: `test/sse.test.ts`; real HTTP
    - Cover: two SSE clients both receive a posted Update within 2 seconds, a client connecting with `since=k` receives `k+1..N`, keep-alive comment appears, stream close releases the stream
    - _Requirements: 3.2, 3.5, 3.8, 4.1_

- [x] 8. [Milestone 1] Static assets and minimal browser client
  - [x] 8.1 Implement the static asset server and mount it in the router
    - In `src/server/static.ts`, serve files from `dist/public` with correct content types, `/` mapped to `index.html`, and path traversal rejected
    - Mount it in `src/server/router.ts` as the fallback for `GET` requests
    - Verify: `npm run build` succeeds
    - _Requirements: 8.1, 8.5_

  - [x] 8.2 Create the minimal page `public/index.html`
    - Handle input, update text input, Task checkbox, POST button, a Timeline container, a Connection_Indicator text element, an error region, and a `<script type="module">` pointing at the local client bundle
    - Reference only same-origin assets
    - Verify: `npm run build` copies it to `dist/public`
    - _Requirements: 1.9, 4.6, 4.7, 8.2, 10.6, 10.7_

  - [x] 8.3 Implement the client Timeline merge function
    - In `src/client/timeline.ts`, implement `mergeUpdate(display, incoming)` that inserts by `seq` in ascending order and discards a `seq` that is already present
    - Verify: `npm run build` succeeds
    - _Requirements: 3.4, 3.6_

  - [ ]* 8.4 Write property test for Client Merge Confluence
    - File: `test/merge.property.test.ts`
    - **Property 6: Client Merge Confluence**
    - **Validates: Requirements 3.4, 3.6**

  - [x] 8.5 Implement the client SSE wrapper
    - In `src/client/sse-client.ts`, open one `EventSource` to `/api/events?since=0` on load, track `Last_Seen_Number` in memory, request catch-up from `Last_Seen_Number` when a gap is detected, handle the `reset` event by clearing the display and reconnecting from 0, and drive the Connection_Indicator (`connected` on open, `reconnecting` within 2 seconds on error)
    - Verify: `npm run build` succeeds
    - _Requirements: 3.1, 3.7, 4.2, 4.3, 4.5, 4.6, 4.7, 4.8_

  - [x] 8.6 Implement the post line renderer
    - In `src/client/render.ts`, implement a pure function that renders a Post_Update as a line with Sequence_Number, Handle, timestamp and text, plus a `[TASK]` marker and the Task_State `open` when the Task flag is true
    - Verify: `npm run build` succeeds
    - _Requirements: 1.9, 1.10_

  - [x] 8.7 Implement the client app wiring for posting
    - In `src/client/app.ts`, connect the form to `POST /api/posts`; on success clear the text field and keep the Handle; on rejection show the error and keep the typed text
    - Feed SSE Updates through `mergeUpdate` into `render`
    - Verify: `npm run build` succeeds
    - _Requirements: 1.1, 1.2, 1.9, 1.11, 1.12, 3.4_

- [x] 9. [Milestone 1] Server startup and LAN binding
  - [x] 9.1 Implement `main.ts`
    - In `src/server/main.ts`, call `createCore`, build the router, listen on `0.0.0.0` and `PORT` (default 3000), and print one `http://<ip>:<port>` URL per non-loopback IPv4 address
    - On a `StartupError` print the line number and reason and exit non-zero; on `EADDRINUSE` print the port and exit non-zero
    - Verify: `npm run build` succeeds
    - _Requirements: 5.13, 5.14, 9.1, 9.2, 9.3, 9.7_

  - [x] 9.2 Add the one-command start script
    - In `package.json`, add `start` that builds if needed and runs `node dist/server/main.js`
    - Verify: `npm start` prints the LAN URLs and serves the page
    - _Requirements: 9.4_

- [x] 10. Checkpoint - First runnable slice: live POST over SSE that survives a restart
  - Run `npm test` and ensure all tests pass, ask the user if questions arise.
  - Verify on the real network:
    - Run `npm start` on a laptop and note the printed `http://<ip>:3000` URL
    - Open that URL in two browsers on the same network (for example laptop and phone)
    - Post an update (Handle plus text) in the first browser; it must appear in the second browser within 2 seconds without a reload, and the indicator must read `connected`
    - Post one update with the Task flag; both browsers must show the `[TASK]` marker and `open`
    - Stop the server, run `npm start` again, and reload both browsers; the full history must be shown with the same Sequence_Numbers, and the next post must continue with the following number
  - _Requirements: 1.1, 3.2, 4.1, 5.3, 5.4, 9.1, 9.3_

- [x] 11. [Milestone 1] Terminal look and phone usability
  - [x] 11.1 Create the terminal stylesheet
    - In `public/style.css`, apply a black background, green monospace text using a device-installed font stack with no web fonts, a base font size of at least 16 px, color pairs with at least 7:1 contrast, controls of at least 44 px by 44 px, and a layout with no horizontal scroll at 320 px
    - Link it from `public/index.html`
    - Verify: `npm run build` copies it to `dist/public`
    - _Requirements: 8.3, 10.1, 10.2, 10.3, 10.4, 10.5, 10.7_

  - [ ]* 11.2 Write example tests for stylesheet facts
    - File: `test/style.test.ts`
    - Check the contrast ratio of each declared color pair, the base font size, the minimum control size, and the monospace font stack
    - _Requirements: 10.1, 10.2, 10.3, 10.4_

- [x] 12. [Milestone 1] Offline-only assets
  - [x] 12.1 Write the offline-asset scan test
    - File: `test/offline-assets.test.ts`
    - Enumerate every file under `dist/public`, request each from a running server, and check that no `src`, `href`, `action`, `@import`, `url()`, `fetch` or `EventSource` reference uses a scheme or a protocol-relative prefix that points off-origin
    - _Requirements: 8.1, 8.2, 8.4_

  - [ ]* 12.2 Write an example test that the server starts and serves the client with no network
    - File: `test/offline-serve.test.ts`
    - Start the server bound to loopback only and request `/` and the client script
    - _Requirements: 8.5_

- [x] 13. [Milestone 1] Deployment configuration and README
  - [x] 13.1 Make the start path host-friendly
    - In `package.json`, add an `engines` field for Node LTS and make sure the build and start scripts use only the environment variables `PORT` and `GHOST_LINE_DATA_FILE` for host settings
    - Verify: `PORT=4000 npm start` listens on 4000
    - _Requirements: 9.2, 9.5, 5.6_

  - [x] 13.2 Write the README for Milestone 1
    - In `README.md`, document the one-command start, the LAN URL, the environment variables, free-host deployment from the same code, and that persistence on a free web host may not survive a redeploy or restart with the staff laptop as the reference case
    - _Requirements: 9.4, 9.5, 9.6_

- [x] 14. Checkpoint - Milestone 1 complete
  - Ensure all tests pass, ask the user if questions arise.
  - Confirm that Requirements 1 to 10 are covered before starting Milestone 2.

### Milestone 2

- [x] 15. [Milestone 2] Handle identity
  - [x] 15.1 Implement `handleKey`
    - In `src/shared/validation.ts`, implement `handleKey(handle)`: trim, collapse whitespace runs, NFC-normalize, lower-case
    - Verify: `npm run build` succeeds
    - _Requirements: 11.5, 11.6, 11.7_

  - [ ]* 15.2 Write property test for Handle_Key Normalization Idempotence
    - File: `test/handle-key-idempotence.property.test.ts`
    - **Property 12: Handle_Key Normalization Idempotence**
    - **Validates: Requirements 11.6**

  - [ ]* 15.3 Write property test for Handle_Key Equivalence
    - File: `test/handle-key-equivalence.property.test.ts`
    - **Property 13: Handle_Key Equivalence**
    - **Validates: Requirements 11.5, 11.7**

  - [x] 15.4 Implement client Handle storage and control gating
    - In `src/client/handle.ts`, read and write the Handle in `localStorage`, fill the Handle field on load, use the new Handle for later actions on change, and expose whether the trimmed Handle is empty
    - In `src/client/app.ts`, disable the post control and show a prompt to enter a Handle while it is empty (claim and resolve gating is added in task 22.5)
    - Verify: `npm run build` succeeds
    - _Requirements: 11.1, 11.2, 11.3, 11.4_

- [x] 16. [Milestone 2] Task state derived from the Timeline
  - [x] 16.1 Implement `deriveTaskView`
    - In `src/shared/tasks.ts`, define `TaskView` and implement `deriveTaskView(entries, taskId)` as a pure fold: `open`, then the first accepted claim gives `claimed` with Owner, then the first accepted resolve gives `resolved` with Closing_Note
    - Use `handleKey` for Owner comparisons
    - Verify: `npm run build` succeeds
    - _Requirements: 15.1, 15.2, 15.3_

  - [ ]* 16.2 Write property test for Task State Transition Legality
    - File: `test/task-transitions.property.test.ts`
    - **Property 16: Task State Transition Legality**
    - **Validates: Requirements 15.1, 15.3**

  - [x] 16.3 Add the Task index to `TimelineStore`
    - In `src/server/timeline-store.ts`, maintain a `Map<number, TaskView>` updated on `append` using `deriveTaskView`, and add `taskView(taskId)`
    - No Task_State is stored anywhere except as a derivation
    - Verify: `npm run build` succeeds and existing tests still pass
    - _Requirements: 15.1, 15.2_

- [x] 17. [Milestone 2] Claim a Task
  - [x] 17.1 Add claim handling to `AppendQueue`
    - In `src/server/append-queue.ts`, handle `{kind:'claim', author, target}` inside the same critical section, re-deriving the Task from the current store
    - Accept only when the target is an open Task
    - Reject with messages for: unknown Task_Id, not a Task, already resolved, `already claimed by <Owner>` (including a claim by the current Owner), and invalid Handle
    - Use the same `seq` series, write-and-flush-before-ack and `onAccepted` path as posts
    - Verify: `npm run build` succeeds
    - _Requirements: 12.1, 12.2, 12.4, 12.5, 12.6, 12.7, 12.8, 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 16.1, 16.2_

  - [x] 17.2 Write property test for Claim Decision Correctness and Single Ownership
    - File: `test/claim.property.test.ts`; at least 100 runs; in-memory writer
    - **Property 14: Claim Decision Correctness and Single Ownership**
    - Generate posts with and without the Task flag, and claims from several Handles including case and whitespace variants, in concurrent interleavings
    - Check: a claim is accepted if and only if the target is an open Task; concurrent claims on one Task accept exactly the lowest `seq` and reject the rest with a message naming the Owner; each Task has at most one accepted claim; the Owner equals the Handle of that claim
    - **Validates: Requirements 12.1, 12.2, 12.4, 12.5, 12.6, 13.1, 13.2, 13.3, 13.4, 13.5, 19.1, 19.2, 19.3, 19.4, 19.5**

  - [x] 17.3 Add `POST /api/claims`
    - In `src/server/router.ts`, add the route using the same body reader and error shape as posts
    - Verify: `npm run build` succeeds
    - _Requirements: 12.1, 12.3, 16.3_

- [x] 18. [Milestone 2] Resolve a Task
  - [x] 18.1 Implement `validateClosingNote`
    - In `src/shared/validation.ts`, trim and require 1 to 280 code points; the error names the 280-character limit
    - Verify: `npm run build` succeeds
    - _Requirements: 14.4_

  - [ ]* 18.2 Extend the Field Length and Content Validation property test to the Closing_Note
    - In `test/validation.property.test.ts`
    - **Property 11: Field Length and Content Validation**
    - **Validates: Requirements 12.7, 14.4**

  - [x] 18.3 Add resolve handling to `AppendQueue`
    - In `src/server/append-queue.ts`, handle `{kind:'resolve', author, target, note}` in the same critical section
    - Accept only when the target is a claimed Task, the submitter's `handleKey` equals the Owner's `handleKey`, and the Closing_Note is valid
    - Reject with messages for: invalid Closing_Note, wrong owner naming the Owner, not claimed, already resolved, unknown Task_Id or not a Task
    - Use the same `seq` series, flush-before-ack and `onAccepted` path as posts
    - Verify: `npm run build` succeeds
    - _Requirements: 14.1, 14.2, 14.4, 14.5, 14.6, 14.7, 14.8, 14.9, 14.10, 16.1, 16.2_

  - [ ]* 18.4 Write property test for Resolve Decision Correctness
    - File: `test/resolve.property.test.ts`
    - **Property 15: Resolve Decision Correctness**
    - **Validates: Requirements 14.1, 14.2, 14.5, 14.6, 14.7, 14.8, 19.5**

  - [x] 18.5 Add `POST /api/resolves`
    - In `src/server/router.ts`, add the route using the same body reader and error shape as posts
    - Verify: `npm run build` succeeds
    - _Requirements: 14.1, 14.3, 16.3_

- [x] 19. [Milestone 2] Replay rules for claim and resolve
  - [x] 19.1 Add semantic replay checks to `parseDataFile`
    - In `src/server/data-file.ts`, fold each Entry through `deriveTaskView` during parsing and report `malformed` with line number and reason for: a second claim for one Task, a claim or resolve targeting a non-Task, a resolve whose Handle_Key differs from the Owner, and a resolve on an unclaimed Task
    - Incomplete_Tail handling stays unchanged for `claim` and `resolve` Entries
    - Verify: `npm run build` succeeds and existing tests still pass
    - _Requirements: 15.4, 15.6, 16.6_

  - [ ]* 19.2 Extend the Malformed Entry Rejection property test with semantic violations
    - In `test/malformed.property.test.ts`
    - **Property 9: Malformed Entry Rejection**
    - **Validates: Requirements 15.6, 20.4**

- [x] 20. [Milestone 2] Extend required property tests to claim and resolve
  - [x] 20.1 Extend the Serialization Round Trip property test
    - In `test/round-trip.property.test.ts`, generate whole valid sequences that include claims and resolves
    - **Property 10: Serialization Round Trip**
    - **Validates: Requirements 6.8, 6.9, 20.5**

  - [x] 20.2 Extend the Sequence Number Integrity property test
    - In `test/sequence.property.test.ts`, include accepted and rejected claims and resolves
    - **Property 1: Sequence Number Integrity**
    - **Validates: Requirements 16.1, 20.1**

  - [x] 20.3 Extend the Rejection Leaves State Unchanged property test
    - In `test/rejection.property.test.ts`, include rejected claims and resolves of every rejection reason and a simulated write failure
    - **Property 3: Rejection Leaves State Unchanged**
    - **Validates: Requirements 12.8, 13.6, 14.9, 19.6**

  - [x] 20.4 Extend the Restart Replay Determinism property test
    - In `test/restart.property.test.ts`, include claims and resolves and compare Task_State, Owner and Closing_Note of every Task before and after the restart
    - **Property 7: Restart Replay Determinism**
    - **Validates: Requirements 15.4, 19.7, 20.1**

  - [x] 20.5 Extend the Incomplete Tail Recovery property test
    - In `test/tail.property.test.ts`, include `claim` and `resolve` Entries and check the Task_State after startup equals the one derived from the preceding complete Entries
    - **Property 8: Incomplete Tail Recovery**
    - **Validates: Requirements 16.6, 20.3**

  - [ ]* 20.6 Extend the Catch-Up Completeness and Ordering property test
    - In `test/catchup.property.test.ts`, include all three Kinds and check Task_State derived from caught-up Updates equals that of the full Timeline
    - **Property 4: Catch-Up Completeness and Ordering**
    - **Validates: Requirements 16.4, 20.2**

- [x] 21. Checkpoint - Server side of Milestone 2 complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 22. [Milestone 2] Task board in the browser
  - [x] 22.1 Extend the renderer to claim, resolve and task rows
    - In `src/client/render.ts`, render Claim_Update and Resolve_Update lines (Sequence_Number, Handle, timestamp, target Task_Id, and the Closing_Note for a resolve) and a task-list row from a `TaskView` (Task_Id, text, posting Handle, Task_State, Owner when present, Closing_Note when present)
    - Show the current Task_State on a Task post line
    - Verify: `npm run build` succeeds
    - _Requirements: 1.10, 16.5, 17.1_

  - [x] 22.2 Write property test for Rendering Completeness
    - File: `test/render.property.test.ts`
    - **Property 17: Rendering Completeness**
    - **Validates: Requirements 1.9, 1.10, 3.3, 16.3, 16.5, 17.1**

  - [x] 22.3 Implement the pure task-control decision function
    - In `src/client/controls.ts`, implement `controlsFor(taskView, viewerHandle)` returning one of: CLAIM, RESOLVE with Closing_Note field, Owner text only, or none, using `handleKey` for the owner comparison and requiring a non-empty trimmed viewer Handle for CLAIM
    - Verify: `npm run build` succeeds
    - _Requirements: 11.3, 17.2, 17.3, 17.4, 17.5_

  - [ ]* 22.4 Write property test for Task Control Visibility
    - File: `test/controls.property.test.ts`
    - **Property 18: Task Control Visibility**
    - **Validates: Requirements 11.3, 17.2, 17.3, 17.4, 17.5**

  - [x] 22.5 Build the task list from the displayed Timeline
    - In `src/client/app.ts` and `public/index.html`, add a task list container and recompute every `TaskView` with `deriveTaskView` whenever the displayed Timeline changes, then render rows and controls with `controlsFor`
    - Re-render when the Handle changes
    - Verify: `npm run build` succeeds
    - _Requirements: 11.3, 15.5, 17.1, 17.6_

  - [ ]* 22.6 Write property test for Client/Server Task-View Consistency
    - File: `test/task-view-consistency.property.test.ts`
    - **Property 5: Client/Server Task-View Consistency**
    - **Validates: Requirements 15.5**

  - [x] 22.7 Wire the CLAIM and RESOLVE actions
    - In `src/client/app.ts`, send `POST /api/claims` and `POST /api/resolves` with the current Handle (and the Closing_Note for a resolve)
    - Disable the control that started the request while it is in progress
    - Verify: `npm run build` succeeds
    - _Requirements: 12.1, 14.1, 17.7_

  - [x] 22.8 Show rejection messages in a labelled error region
    - In `src/client/app.ts` and `public/index.html`, display each rejection (for example `already claimed by <Owner>`) in a region labelled `ERROR` within 2 seconds, keep it visible until dismissed or another action is submitted
    - Verify: `npm run build` succeeds
    - _Requirements: 13.7, 13.8, 17.9_

  - [x] 22.9 Style the task board
    - In `public/style.css`, style task rows, CLAIM and RESOLVE controls and the Closing_Note field with touch targets of at least 44 px by 44 px, an error region with at least 7:1 contrast, and no horizontal scroll at 320 px
    - Verify: `npm run build` copies the stylesheet
    - _Requirements: 17.8, 17.9, 17.10_

  - [x] 22.10 Add the trusted-network notice to the page
    - In `public/index.html`, add a visible notice that the board runs on a trusted network, has no login and does not verify names
    - Verify: `npm run build` copies the page
    - _Requirements: 18.1, 18.2_

- [x] 23. [Milestone 2] Documentation and end-to-end tests
  - [x] 23.1 Add the trust model to the README
    - In `README.md`, state the Trusted_LAN assumption and no authentication, that any person who enters a Handle is treated as that Handle, that a public free-host deployment lets anyone post, claim and resolve under any Handle, and list authentication and per-person authorization as non-goals
    - _Requirements: 18.3, 18.4, 18.5_

  - [ ]* 23.2 Write integration test for claim and resolve over HTTP and SSE
    - File: `test/http-claims.test.ts`; real HTTP with a temp data file
    - Cover: two SSE clients see a claim and a resolve within 2 seconds, two simultaneous claims give one success and one `already claimed by <Owner>`, resolve by a non-Owner is rejected naming the Owner
    - _Requirements: 12.3, 13.3, 13.4, 14.3, 14.5_

- [x] 24. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

### Milestone 3

- [x] 25. [Milestone 3] Assign Update model and serialization
  - [x] 25.1 Add a field label to `validateHandle`
    - In `src/shared/validation.ts`, change the signature to `validateHandle(raw, field = 'Handle')` so the error message names the field (`Handle`, `Assignee` or `GHOST_LINE_MANAGER`) and still states the Handle rules; the default keeps every existing message unchanged
    - Verify: `npm run build` succeeds, and `npm test` still passes with no changed message for existing callers
    - _Requirements: 21.4, 23.3, 23.8_

  - [x] 25.2 Add `AssignUpdate` to the shared types
    - In `src/shared/types.ts`, add `'assign'` to `Kind`, define `AssignUpdate` (`kind: 'assign'`, `target: number`, `assignee: string`) and add it to the `Update` union
    - Where a switch over `Update` no longer compiles (for example in `src/client/render.ts`), add a minimal `assign` case; tasks 26.1, 33.3 and 33.4 replace it with the final behavior
    - Verify: `npm run build` succeeds
    - _Requirements: 6.11, 16.1_

  - [x] 25.3 Serialize `assign` Entries
    - In `src/server/data-file.ts`, make `serializeEntry` write an `assign` Update as one line with the fields `seq`, `kind`, `author`, `target`, `assignee`, `at` and exactly one trailing `\n`
    - Verify: `npm run build` succeeds, and a quick call on an `assign` Update returns one line with those six fields
    - _Requirements: 6.1, 6.11_

  - [x] 25.4 Parse and schema-validate `assign` Entries
    - In `src/server/data-file.ts`, make `parseEntry` accept Kind `assign` with exactly the fields `seq`, `kind`, `author`, `target` (positive integer), `assignee` and `at`
    - Validate `author` and `assignee` with `validateHandle` (label `Assignee` for the assignee); an invalid `assignee` is a malformed Entry
    - Do not compare `author` with any Manager and take no Manager parameter
    - Verify: `npm run build` succeeds, and `parseEntry(serializeEntry(assignUpdate))` returns the same Update
    - _Requirements: 6.5, 6.6, 6.11, 24.3, 24.4, 5.15_

  - [x] 25.5 Extend the Serialization Round Trip property test to `assign`
    - In `test/round-trip.property.test.ts`, add generated `assign` Updates (including Assignees with quotation marks, backslashes, newlines, tabs, non-ASCII characters, emoji, U+2028 and U+2029) to the single-Entry and whole-sequence generators; at least 100 runs
    - **Property 10: Serialization Round Trip**
    - **Validates: Requirements 6.8, 6.9, 6.10, 6.11, 20.6**
    - Verify: `npm test` passes

- [x] 26. [Milestone 3] Task derivation and replay for assign
  - [x] 26.1 Apply `assign` in `deriveTaskView`
    - In `src/shared/tasks.ts`, make an `assign` Entry that targets an open or claimed Task (with `seq` greater than the Task_Id) set the state to `claimed`, the Owner to the Assignee and `ownerKey` to `handleKey(assignee)`; record `ownerSeq` as the `seq` of the latest accepted claim or assign
    - Keep the resolve rule (applied only from the Owner's Handle_Key at that point), and make a resolved Task ignore later `assign` Entries
    - Verify: `npm run build` succeeds, and a quick call on post, claim, assign, resolve Entries gives the Assignee as Owner and `resolved` at the end
    - _Requirements: 15.1, 15.3, 22.2, 22.3, 22.4, 25.1, 25.2, 25.3_

  - [x] 26.2 Index `assign` in `TimelineStore`
    - In `src/server/timeline-store.ts`, make `append` refresh the Task index for an `assign` Update through `deriveTaskView`, so `taskView(id)` shows `claimed` and the new Owner
    - Verify: `npm run build` succeeds and existing tests pass
    - _Requirements: 15.1, 15.2, 25.1_

  - [x] 26.3 Add structural `assign` checks to `parseDataFile`
    - In `src/server/data-file.ts`, treat an `assign` Entry as malformed (line number and reason) when its target is not an earlier Update, is an earlier Update with `task: false`, or is a Task that is `resolved` at that point of the replay; a valid `assign` Entry sets the replayed state to `claimed` and the Owner to the Assignee
    - `parseDataFile` and the loader keep no Manager parameter and never compare the `author` of an `assign` Entry with a Manager, so a missing or different Manager loads every valid `assign` Entry
    - Verify: `npm run build` succeeds, and a quick call loads a valid file with an `assign` Entry and rejects each of the three structural violations with the line number
    - _Requirements: 24.1, 24.2, 24.3, 24.4, 24.5, 24.6, 5.13, 5.14_

  - [x] 26.4 Make the claim and resolve replay rules aware of assign
    - In `src/server/data-file.ts`, treat a `claim` Entry for a Task that already holds an `assign` Entry as malformed, and compare the `resolve` author with the Owner at that point of the replay (the latest claim or assign), so a resolve by a previous Owner is malformed
    - Verify: `npm run build` succeeds and existing tests pass
    - _Requirements: 13.2, 15.6, 25.4_

- [x] 27. [Milestone 3] Manager configuration
  - [x] 27.1 Implement `loadManagerConfig`
    - In `src/server/manager.ts`, define `ManagerConfig = { handle, key }` and `loadManagerConfig(env)`: `GHOST_LINE_MANAGER` unset gives `{ ok: true, manager: null }`; a value that fails `validateHandle(value, 'GHOST_LINE_MANAGER')` (empty after trimming, over 32 characters, control character) gives `{ ok: false, error }` that names the variable and states the Handle rules; a valid value is stored trimmed and whitespace-collapsed with its letter case and `key = handleKey(handle)`
    - Verify: `npm run build` succeeds, and quick calls with unset, valid, empty and 33-character values return the expected results
    - _Requirements: 21.1, 21.3, 21.4, 21.5, 21.6_

  - [x] 27.2 Load the Manager at startup and print the startup line
    - In `src/server/main.ts`, call `loadManagerConfig(process.env)` before `createCore`; on `ok: false` print the error and exit non-zero before the Data_File is read; otherwise print one line, `Manager: <Manager_Handle>` or a line that states no Manager is configured and ASSIGN is disabled
    - Verify: `npm run build` succeeds; with `GHOST_LINE_MANAGER` set to an empty string the process exits non-zero and does not open the Data_File
    - _Requirements: 21.2, 21.3, 21.4_

  - [ ]* 27.3 Write example tests for Manager startup
    - File: `test/manager-config.test.ts`
    - Cover: unset, valid with letter case kept, empty, 33 characters, control character, and the key used for comparison
    - _Requirements: 21.1, 21.3, 21.4, 21.5, 21.6_

- [x] 28. [Milestone 3] Assign in the Append Queue
  - [x] 28.1 Add the assign action and the Manager option to `AppendQueue`
    - In `src/server/append-queue.ts`, add `AssignAction` (`kind: 'assign'`, `author`, `target`, `assignee`, all `unknown`) to `PendingAction`, and add `manager: ManagerConfig | null` to `AppendQueueOptions`; for now an `assign` action returns the rejection of requirement 23.2 when `manager` is null and is handled by task 28.3 and 28.4 otherwise
    - Verify: `npm run build` succeeds and existing tests pass
    - _Requirements: 21.5, 22.1, 23.2_

  - [x] 28.2 Pass the Manager from startup to the queue and the core
    - In `src/server/core.ts`, add `manager: ManagerConfig | null` to `CoreOptions` and `Core` and pass it to `AppendQueue`; in `src/server/main.ts`, pass the loaded Manager to `createCore`
    - `loadDataFile` and `createCore`'s loading step receive no Manager
    - Verify: `npm run build` succeeds and existing tests pass (tests that call `createCore` without `manager` default to `null`)
    - _Requirements: 21.1, 24.4, 26.1_

  - [x] 28.3 Implement the ordered assign rejection checks
    - In `src/server/append-queue.ts`, evaluate an assign inside the same critical section against the current store, returning the error of the first applicable check in the order of requirement 23.9: no Manager (23.2), invalid submitting Handle (23.3), Handle_Key differs from the Manager's (23.4, message names the Manager_Handle), unknown Task_Id (23.5), not a Task (23.6), Task already resolved (23.7), invalid Assignee with the Assignee label (23.8)
    - A rejected assign leaves the store, the Data_File, the next `seq` and the `onAccepted` call count unchanged
    - Verify: `npm run build` succeeds, and a quick call with each violation returns the message of that criterion
    - _Requirements: 23.2, 23.3, 23.4, 23.5, 23.6, 23.7, 23.8, 23.9, 23.10, 14.10_

  - [x] 28.4 Implement the accept path for an assign
    - In `src/server/append-queue.ts`, when every check passes, assign the next `seq` only after the writer flushes, build the `AssignUpdate` with the Assignee trimmed and whitespace-collapsed (letter case kept), append it to the store, call `onAccepted`, and return it; an assign to the Handle that already owns the Task is accepted
    - Verify: `npm run build` succeeds, and a quick call shows open to claimed with the Assignee as Owner, and a re-assign of a claimed Task changing the Owner
    - _Requirements: 22.1, 22.2, 22.3, 22.4, 22.5, 16.1, 16.2, 5.1, 25.6, 25.7_

  - [x] 28.5 Make claim and resolve decisions use the Owner after assign
    - In `src/server/append-queue.ts`, make the claim rejection `already claimed by <Owner>` name the current Owner as derived from the latest claim or assign (so a claim that loses to an assign names the Assignee), and make the resolve check compare with that same Owner (so a previous Owner and a Manager who is not the Owner are rejected naming the Owner)
    - Verify: `npm run build` succeeds, and a quick call shows a claim after an assign rejected with the Assignee's name
    - _Requirements: 13.4, 13.5, 14.5, 25.4, 25.5, 25.8_

- [x] 29. [Milestone 3] Assign and Manager routes
  - [x] 29.1 Add `POST /api/assigns`
    - In `src/server/router.ts`, add the route with `readActionBody` (4096-byte cap, invalid JSON rejected with the cause), pass `author`, `target` and `assignee` unchecked to `core.queue.enqueue({ kind: 'assign', ... })`, and answer with `sendActionResult`; ignore any `seq` field
    - Verify: `npm run build` succeeds, and a `curl` of an invalid body returns 400 with `{ "error": ... }`
    - _Requirements: 22.1, 22.6, 23.1, 2.7_

  - [x] 29.2 Add `GET /api/manager`
    - In `src/server/router.ts`, add the route returning `{ "manager": "<Manager_Handle>" }` or `{ "manager": null }` from `core.manager`; it never reads the Timeline or the Data_File
    - Verify: `npm run build` succeeds, and a `curl` returns the configured Handle or `null`
    - _Requirements: 26.1_

  - [ ]* 29.3 Write integration test for assign over HTTP and SSE
    - File: `test/http-assigns.test.ts`; real HTTP with a temp data file and a configured Manager
    - Cover: two SSE clients see an accepted assign within 2 seconds, a non-Manager is rejected naming the Manager, `GET /api/manager` with and without a Manager, oversize and invalid JSON bodies
    - _Requirements: 22.6, 23.1, 23.2, 23.4, 26.1_

- [ ] 30. [Milestone 3] Property tests for assign
  - [ ] 30.1 Extend the shared test generators with assign actions and Managers
    - In `test/support/actions.ts`, add an `assign` action generator (Handles that differ from the Manager_Handle only in letter case and whitespace, valid and invalid Assignees, valid and invalid targets) and a `ManagerConfig | null` generator
    - Verify: `npm run build` succeeds and existing property tests pass
    - _Requirements: 27.1, 28.1_

  - [ ] 30.2 Extend the Claim Decision Correctness and Single Ownership property test to assign
    - In `test/claim.property.test.ts`, generate assigns and concurrent claims and assigns for the same Task; at least 100 runs
    - Check: at every prefix each claimed or resolved Task has exactly one Owner, a Task has at most one claim and no claim after an assign, and the Owner equals the Handle of the latest accepted claim or assign
    - **Property 14: Claim Decision Correctness and Single Ownership**
    - **Validates: Requirements 13.2, 25.1, 25.2, 28.1, 28.2, 28.4**
    - Verify: `npm test` passes

  - [ ] 30.3 Extend the Rejection Leaves State Unchanged property test to assign
    - In `test/rejection.property.test.ts`, include rejected assigns of every reason (including no Manager configured and a simulated write failure); at least 100 runs
    - Check the Timeline, the Data_File bytes, the next `seq` and the `onAccepted` call count are identical before and after
    - **Property 3: Rejection Leaves State Unchanged**
    - **Validates: Requirements 23.10, 27.5, 27.6**
    - Verify: `npm test` passes

  - [ ] 30.4 Write the property test: only the Manager can assign
    - File: `test/assign-manager.property.test.ts`; at least 100 runs; in-memory writer
    - Generate posts, claims, resolves and assigns from several Handles including case and whitespace variants of the Manager_Handle, with and without a Manager; check an assign is accepted if and only if a Manager is configured, the submitting Handle_Key equals the Manager's, the target is an open or claimed Task and the Assignee is valid; every accepted Assign_Update has an author whose Handle_Key equals the Manager's; with no Manager every assign is rejected; with several violations the error is that of the first applicable check in the order of requirement 23.9
    - **Property 19: Only the Manager Can Assign**
    - **Validates: Requirements 21.5, 22.1, 23.2, 23.3, 23.4, 23.5, 23.6, 23.7, 23.8, 23.9, 27.1, 27.2, 27.3, 27.6**
    - Verify: `npm test` passes

  - [ ] 30.5 Write the property test: the Owner after ASSIGN is the Assignee
    - File: `test/assign-owner.property.test.ts`; at least 100 runs; in-memory writer
    - Check after every accepted assign the Task is `claimed` and the Owner equals the Assignee (also when the Assignee already owned it); the derived Owner of every Task equals the Owner from an independent model that replays the accepted actions in ascending `seq` order; a resolve is accepted only from the new Owner's Handle_Key (a previous Owner and a Manager who is not the Owner are rejected); for a concurrent claim and assign on one open Task the lower `seq` decides (claim first: both accepted and the Assignee owns; assign first: the claim is rejected with `already claimed by <Assignee>`)
    - **Property 20: Owner After Assign and Sequence-Order Resolution**
    - **Validates: Requirements 22.2, 22.3, 22.4, 25.1, 25.3, 25.4, 25.5, 25.6, 25.7, 25.8, 27.4, 28.3, 28.5, 28.6**
    - Verify: `npm test` passes

  - [ ] 30.6 Extend the Sequence Number Integrity property test to assign
    - In `test/sequence.property.test.ts`, include accepted and rejected assigns with a configured Manager; at least 100 runs
    - **Property 1: Sequence Number Integrity**
    - **Validates: Requirements 16.1, 20.6**
    - Verify: `npm test` passes

  - [ ] 30.7 Extend the Restart Replay Determinism property test to assign
    - In `test/restart.property.test.ts`, include assigns and compare Task_State, Owner and Closing_Note of every Task before and after the restart; restart with the same Manager, no Manager and a different Manager; at least 100 runs
    - **Property 7: Restart Replay Determinism**
    - **Validates: Requirements 15.4, 20.6, 24.6, 28.7**
    - Verify: `npm test` passes

  - [ ] 30.8 Extend the Incomplete Tail Recovery property test to assign
    - In `test/tail.property.test.ts`, include `assign` Entries (including as the truncated last Entry) and check the Task_State and Owner after startup equal those derived from the preceding complete Entries; at least 100 runs
    - **Property 8: Incomplete Tail Recovery**
    - **Validates: Requirements 16.6, 20.6**
    - Verify: `npm test` passes

  - [ ]* 30.9 Extend the Malformed Entry Rejection property test with structural assign violations
    - In `test/malformed.property.test.ts` (create it if missing), add corruptions of a non-last `assign` Entry: resolved target, unknown or non-Task target, invalid Assignee; never change an `assign` author to a non-Manager
    - **Property 9: Malformed Entry Rejection**
    - **Validates: Requirements 20.6, 24.1, 24.2, 24.3, 24.5**

  - [ ]* 30.10 Write the property test: replay is independent of the Manager
    - File: `test/replay-manager.property.test.ts`
    - Load a generated valid Data_File with `assign` Entries with no Manager, a different Manager and the same Manager; check startup succeeds, the Timeline equals the generated Timeline, Task_State and Owner of every Task match, and the next Update gets `N+1`
    - **Property 21: Replay Is Independent of the Manager**
    - **Validates: Requirements 21.7, 24.4, 24.6, 27.7**

  - [ ]* 30.11 Extend the Catch-Up Completeness property test to assign
    - In `test/catchup.property.test.ts` (create it if missing), include `assign` Updates and check Task_State and Owner derived from caught-up Updates equal those of the full Timeline
    - **Property 4: Catch-Up Completeness and Ordering**
    - **Validates: Requirements 16.4, 20.6**

  - [ ]* 30.12 Extend the Task State Transition Legality property test to assign
    - In `test/task-transitions.property.test.ts` (create it if missing), allow `claimed` to `claimed` with a new Owner by assign and check no other path
    - **Property 16: Task State Transition Legality**
    - **Validates: Requirements 15.3, 22.2, 22.3**

  - [ ]* 30.13 Extend the Resolve Decision Correctness property test to assign
    - In `test/resolve.property.test.ts` (create it if missing), check a previous Owner is rejected after re-assignment and the Manager is rejected when not the Owner
    - **Property 15: Resolve Decision Correctness**
    - **Validates: Requirements 25.4, 25.5, 28.5**

- [ ] 31. Checkpoint - Server side of Milestone 3 complete
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 32. [Milestone 3] Manager configuration in the browser
  - [ ] 32.1 Implement the client Manager module
    - In `src/client/manager.ts`, implement `fetchManager()` that requests `GET /api/manager` and returns the Handle or `null` (a failed request returns `null`), and `isManager(currentHandle, manager)` that compares with `handleKey`
    - Verify: `npm run build` succeeds
    - _Requirements: 26.1, 26.2, 26.5, 26.6_

  - [ ] 32.2 Load and show the Manager in the page
    - In `public/index.html`, add an element for the Manager_Handle; in `src/client/app.ts`, call `fetchManager` on page load, keep the result in memory, show the Manager_Handle when one is configured, and call `fetchManager` again whenever the SSE stream reconnects
    - Verify: `npm run build` succeeds; with `GHOST_LINE_MANAGER` set the page shows the Manager_Handle, and without it shows none
    - _Requirements: 26.2, 26.3_

- [ ] 33. [Milestone 3] Timeline line wording and task list order
  - [ ] 33.1 Show `[TASK]` only on post lines
    - In `src/client/render.ts`, change `postLine`, `formatPostLine` and `renderPostLine` to show the `[TASK]` marker for a Task post and no Task_State (remove the state parameter); update the callers in `src/client/app.ts`
    - Verify: `npm run build` succeeds
    - _Requirements: 1.9, 1.10_

  - [ ] 33.2 Use the new wording for claim and resolve lines
    - In `src/client/render.ts`, change `formatClaimLine` and `renderClaimLine` to `<handle> CLAIMED #<id>` and `formatResolveLine` and `renderResolveLine` to `<handle> RESOLVED #<id>: <note>`, each with the Sequence_Number and timestamp
    - Verify: `npm run build` succeeds
    - _Requirements: 16.5_

  - [ ] 33.3 Add the assign line renderer
    - In `src/client/render.ts`, add `assignLine`, `formatAssignLine` and `renderAssignLine` for `<manager> ASSIGNED #<id> to <assignee>`, where `<manager>` is the author of the Update, with Sequence_Number and timestamp; use `textContent` only; replace the placeholder case from task 25.2
    - Verify: `npm run build` succeeds
    - _Requirements: 16.5_

  - [ ] 33.4 Show assign lines in the Timeline
    - In `src/client/app.ts`, route an `assign` Update to `renderAssignLine` where the Timeline lines are built; Task_State changes still refresh the task list
    - Verify: `npm run build` succeeds
    - _Requirements: 16.3, 16.5, 17.6_

  - [ ] 33.5 Implement `sortTasks`
    - In `src/client/render.ts`, add pure `sortTasks(views)` ordering by Task_State `open`, `claimed`, `resolved` and by ascending Task_Id within a state, returning a new array
    - Verify: `npm run build` succeeds
    - _Requirements: 17.11_

  - [ ] 33.6 Implement `summaryLine`
    - In `src/client/render.ts`, add pure `summaryLine(views)` returning `<n> total Â· <a> OPEN Â· <b> CLAIMED Â· <c> RESOLVED`; an empty list gives `0 total Â· 0 OPEN Â· 0 CLAIMED Â· 0 RESOLVED`
    - Verify: `npm run build` succeeds
    - _Requirements: 17.12_

  - [ ] 33.7 Render the sorted task list and the Summary_Line
    - In `public/index.html`, add an element under the TASKS heading for the Summary_Line; in `src/client/app.ts`, render the rows in `sortTasks` order and update the Summary_Line on every Task_State change
    - Verify: `npm run build` succeeds; with posts, claims and a resolve the list shows OPEN, then CLAIMED, then RESOLVED, and the Summary_Line counts match
    - _Requirements: 17.6, 17.11, 17.12_

  - [ ] 33.8 Update the Rendering Completeness property test for the new formats
    - In `test/render.property.test.ts`, check the new wording of post (with `[TASK]` and no Task_State), claim, resolve and assign lines, and update any other existing test that asserts the old formats; at least 100 runs
    - **Property 17: Rendering Completeness**
    - **Validates: Requirements 1.9, 1.10, 3.3, 16.3, 16.5, 17.1**
    - Verify: `npm test` passes

  - [ ]* 33.9 Write property test for Task List Order and Summary Line
    - File: `test/task-list.property.test.ts`
    - **Property 22: Task List Order and Summary Line**
    - **Validates: Requirements 17.11, 17.12**

- [ ] 34. [Milestone 3] Manager ASSIGN controls
  - [ ] 34.1 Extend `controlsFor` with the ASSIGN decision
    - In `src/client/controls.ts`, add the Manager as a third parameter and return the existing control plus an `assign` flag that is true only when a Manager is configured, the state is `open` or `claimed`, and the viewer's Handle_Key equals the Manager_Handle's Handle_Key and the viewer Handle is non-empty after trimming; never for a `resolved` Task
    - Verify: `npm run build` succeeds, and a quick call covers Manager, non-Manager, no Manager and resolved
    - _Requirements: 11.3, 17.5, 26.4, 26.5, 26.6_

  - [ ] 34.2 Add the ASSIGN row renderer
    - In `src/client/render.ts`, add `renderAssignRow(doc, view)` that builds the text `ASSIGN TO`, an Assignee field and an ASSIGN control with `textContent` and `type` attributes only
    - Verify: `npm run build` succeeds
    - _Requirements: 26.4, 26.9_

  - [ ] 34.3 Show the ASSIGN row and gate it
    - In `src/client/app.ts`, show the ASSIGN row for each Task whose `controlsFor` result has the `assign` flag, none otherwise; disable the ASSIGN control while the Assignee field is empty after trimming or the Handle is empty, and re-render when the Handle or the Manager changes
    - Verify: `npm run build` succeeds; the row appears for the Manager on OPEN and CLAIMED Tasks only
    - _Requirements: 11.3, 26.4, 26.5, 26.6, 26.7_

  - [ ] 34.4 Wire the ASSIGN action
    - In `src/client/app.ts`, send `POST /api/assigns` with the current Handle, the Task_Id and the Assignee; disable the ASSIGN control while the request is in progress; on acceptance clear that Task's Assignee field; on rejection show the message in the `ERROR` region and keep the typed Assignee
    - Verify: `npm run build` succeeds; a rejected assign shows `ERROR` with the message and keeps the typed name
    - _Requirements: 22.1, 26.8, 26.10, 26.11, 17.9_

  - [ ] 34.5 Style the ASSIGN row
    - In `public/style.css`, give the Assignee field and the ASSIGN control a touch target of at least 44 px by 44 px and keep the row free of horizontal scroll at 320 px
    - Verify: `npm run build` copies the stylesheet
    - _Requirements: 26.9, 17.8, 17.10_

  - [ ] 34.6 Update the trusted-network notice
    - In `public/index.html`, extend the notice so it says the board has no login and does not verify names, including the name of the Manager
    - Verify: `npm run build` copies the page
    - _Requirements: 18.2_

  - [ ]* 34.7 Extend the Task Control Visibility property test to ASSIGN
    - In `test/controls.property.test.ts` (create it if missing), generate Manager configurations and check the ASSIGN decision and that no ASSIGN is shown for a `resolved` Task
    - **Property 18: Task Control Visibility**
    - **Validates: Requirements 11.3, 17.5, 26.4, 26.5, 26.6, 26.7**

  - [ ]* 34.8 Extend the Client/Server Task-View Consistency property test to assign
    - In `test/task-view-consistency.property.test.ts` (create it if missing), include `assign` Updates
    - **Property 5: Client/Server Task-View Consistency**
    - **Validates: Requirements 15.5, 25.1**

- [ ] 35. [Milestone 3] Documentation
  - [ ] 35.1 Document `GHOST_LINE_MANAGER`
    - In `README.md`, document the variable, that unset means no Manager and ASSIGN disabled, that an empty or invalid value stops startup, that changing or removing it never prevents loading existing `assign` Entries, and that only new assigns are checked against the current Manager
    - Verify: the README contains each statement
    - _Requirements: 21.1, 21.3, 21.4, 21.7_

  - [ ] 35.2 Add the Manager to the trust statements
    - In `README.md`, state that the Manager is a self-entered Handle that Ghost Line does not verify, so any person who enters the Manager_Handle can ASSIGN Tasks, and that this follows the Trusted_LAN assumption with no authentication
    - Verify: the README contains the statement
    - _Requirements: 18.3, 18.6_

- [ ] 36. Final checkpoint - Milestone 3 complete
  - Ensure all tests pass, ask the user if questions arise.
  - Verify on the real network with the Manager and two Engineers (three browsers, for example `Maria` as Manager and `Ana` and `Ben` as Engineers):
    - Start with `GHOST_LINE_MANAGER=Maria npm start`; the startup line shows the Manager, and each browser shows `Maria` as the Manager
    - Ana posts two Tasks; as Maria, ASSIGN the OPEN Task to `Ben`; every browser shows `Maria ASSIGNED #<id> to Ben` and the task becomes CLAIMED with Owner Ben, and the Summary_Line updates
    - Ana claims the other Task; as Maria, re-assign that CLAIMED Task to `Ben`; the Owner changes to Ben, and Ana cannot resolve it
    - Ben resolves both Tasks with a Closing_Note; the list shows them under RESOLVED and no ASSIGN row is shown for them
    - As Ana or Ben no ASSIGN row is shown; a forced assign request from a non-Manager is rejected naming the Manager
    - Stop the server and restart with `GHOST_LINE_MANAGER=Maria`, then with `GHOST_LINE_MANAGER=Zoe`, then with the variable unset; each start loads the full history with the same owners, and with no Manager no ASSIGN row is shown
    - Restart with `GHOST_LINE_MANAGER=` (empty); the server exits non-zero with an error that names the variable
  - _Requirements: 21.2, 21.3, 21.4, 21.7, 22.1, 22.6, 24.4, 25.4, 26.3, 26.4_

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP
- Required property tests are Properties 1, 3, 7, 8, 10 (written in Milestone 1 for posts, extended in tasks 20.1 to 20.5) and Property 14 (task 17.2)
- In Milestone 3 the required property tests also cover ASSIGN: Properties 10, 14, 3, 1, 7 and 8 are extended in tasks 25.5, 30.2, 30.3, 30.6, 30.7 and 30.8, and the new Properties 19 and 20 are tasks 30.4 and 30.5; task 33.8 keeps the Property 17 test valid for the new line formats
- Replay of the Data_File takes no Manager input; the Manager is checked only when a new assign is accepted
- Task 10 is the first runnable checkpoint and includes manual verification steps on two browsers
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation
- Property tests validate universal correctness properties; unit and integration tests validate specific examples and timing

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["2.1"] },
    { "id": 3, "tasks": ["2.2", "3.1"] },
    { "id": 4, "tasks": ["2.3", "3.2"] },
    { "id": 5, "tasks": ["3.3"] },
    { "id": 6, "tasks": ["3.4", "3.5", "4.1"] },
    { "id": 7, "tasks": ["4.2"] },
    { "id": 8, "tasks": ["4.3"] },
    { "id": 9, "tasks": ["4.4", "4.5", "5.1"] },
    { "id": 10, "tasks": ["5.2"] },
    { "id": 11, "tasks": ["5.3", "5.4", "5.5", "5.6"] },
    { "id": 12, "tasks": ["5.7", "5.8", "6.1"] },
    { "id": 13, "tasks": ["6.2"] },
    { "id": 14, "tasks": ["6.3", "7.1"] },
    { "id": 15, "tasks": ["7.2"] },
    { "id": 16, "tasks": ["7.3"] },
    { "id": 17, "tasks": ["7.4", "7.5", "8.1"] },
    { "id": 18, "tasks": ["8.2", "8.3"] },
    { "id": 19, "tasks": ["8.4", "8.5", "8.6"] },
    { "id": 20, "tasks": ["8.7"] },
    { "id": 21, "tasks": ["9.1"] },
    { "id": 22, "tasks": ["9.2"] },
    { "id": 23, "tasks": ["10"] },
    { "id": 24, "tasks": ["11.1"] },
    { "id": 25, "tasks": ["11.2", "12.1", "12.2", "13.1"] },
    { "id": 26, "tasks": ["13.2"] },
    { "id": 27, "tasks": ["14"] },
    { "id": 28, "tasks": ["15.1", "16.1"] },
    { "id": 29, "tasks": ["15.2", "15.3", "15.4", "16.2", "16.3", "18.1"] },
    { "id": 30, "tasks": ["17.1", "18.2", "19.1"] },
    { "id": 31, "tasks": ["17.2", "17.3", "18.3", "19.2"] },
    { "id": 32, "tasks": ["18.4", "18.5"] },
    { "id": 33, "tasks": ["20.1", "20.2", "20.3", "20.4", "20.5", "20.6"] },
    { "id": 34, "tasks": ["21"] },
    { "id": 35, "tasks": ["22.1", "22.3"] },
    { "id": 36, "tasks": ["22.2", "22.4", "22.5"] },
    { "id": 37, "tasks": ["22.6", "22.7"] },
    { "id": 38, "tasks": ["22.8"] },
    { "id": 39, "tasks": ["22.9", "22.10"] },
    { "id": 40, "tasks": ["23.1", "23.2"] },
    { "id": 41, "tasks": ["24"] },
    { "id": 42, "tasks": ["25.1", "25.2"] },
    { "id": 43, "tasks": ["25.3", "26.1"] },
    { "id": 44, "tasks": ["25.4", "26.2", "27.1"] },
    { "id": 45, "tasks": ["25.5", "26.3", "27.2", "27.3", "28.1"] },
    { "id": 46, "tasks": ["26.4", "28.2"] },
    { "id": 47, "tasks": ["28.3"] },
    { "id": 48, "tasks": ["28.4"] },
    { "id": 49, "tasks": ["28.5"] },
    { "id": 50, "tasks": ["29.1"] },
    { "id": 51, "tasks": ["29.2"] },
    { "id": 52, "tasks": ["29.3", "30.1"] },
    { "id": 53, "tasks": ["30.2", "30.3", "30.4", "30.5", "30.6", "30.7", "30.8", "30.9", "30.10", "30.11", "30.12", "30.13"] },
    { "id": 54, "tasks": ["31"] },
    { "id": 55, "tasks": ["32.1", "33.1"] },
    { "id": 56, "tasks": ["32.2", "33.2", "34.1"] },
    { "id": 57, "tasks": ["33.3"] },
    { "id": 58, "tasks": ["33.4", "33.5"] },
    { "id": 59, "tasks": ["33.6"] },
    { "id": 60, "tasks": ["33.7", "34.2"] },
    { "id": 61, "tasks": ["33.8", "33.9", "34.3"] },
    { "id": 62, "tasks": ["34.4"] },
    { "id": 63, "tasks": ["34.5", "34.6", "34.7", "34.8"] },
    { "id": 64, "tasks": ["35.1"] },
    { "id": 65, "tasks": ["35.2"] },
    { "id": 66, "tasks": ["36"] }
  ]
}
```
