# Implementation Plan: Ghost Line

## Overview

Ghost Line is implemented in TypeScript on Node.js (the language used by design.md), with `fast-check` and the built-in `node --test` runner for tests. Milestone 1 tasks come first and are ordered so that the first checkpoint (task 10) is a runnable server: two browsers see a POST live over SSE, and the history survives a restart. The remaining Milestone 1 items (terminal styling, offline-asset test, deployment config) follow that checkpoint, then a Milestone 1 completion checkpoint (task 14). Milestone 2 (Requirements 11 to 20) starts only after that.

Property tests for Properties 1, 3, 7, 8, 10 and 14 are required. They are written for posts in Milestone 1 and extended to claim and resolve in Milestone 2. All other property tests are optional.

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

- [-] 10. Checkpoint - First runnable slice: live POST over SSE that survives a restart
  - Run `npm test` and ensure all tests pass, ask the user if questions arise.
  - Verify on the real network:
    - Run `npm start` on a laptop and note the printed `http://<ip>:3000` URL
    - Open that URL in two browsers on the same network (for example laptop and phone)
    - Post an update (Handle plus text) in the first browser; it must appear in the second browser within 2 seconds without a reload, and the indicator must read `connected`
    - Post one update with the Task flag; both browsers must show the `[TASK]` marker and `open`
    - Stop the server, run `npm start` again, and reload both browsers; the full history must be shown with the same Sequence_Numbers, and the next post must continue with the following number
  - _Requirements: 1.1, 3.2, 4.1, 5.3, 5.4, 9.1, 9.3_

- [ ] 11. [Milestone 1] Terminal look and phone usability
  - [ ] 11.1 Create the terminal stylesheet
    - In `public/style.css`, apply a black background, green monospace text using a device-installed font stack with no web fonts, a base font size of at least 16 px, color pairs with at least 7:1 contrast, controls of at least 44 px by 44 px, and a layout with no horizontal scroll at 320 px
    - Link it from `public/index.html`
    - Verify: `npm run build` copies it to `dist/public`
    - _Requirements: 8.3, 10.1, 10.2, 10.3, 10.4, 10.5, 10.7_

  - [ ]* 11.2 Write example tests for stylesheet facts
    - File: `test/style.test.ts`
    - Check the contrast ratio of each declared color pair, the base font size, the minimum control size, and the monospace font stack
    - _Requirements: 10.1, 10.2, 10.3, 10.4_

- [ ] 12. [Milestone 1] Offline-only assets
  - [ ] 12.1 Write the offline-asset scan test
    - File: `test/offline-assets.test.ts`
    - Enumerate every file under `dist/public`, request each from a running server, and check that no `src`, `href`, `action`, `@import`, `url()`, `fetch` or `EventSource` reference uses a scheme or a protocol-relative prefix that points off-origin
    - _Requirements: 8.1, 8.2, 8.4_

  - [ ]* 12.2 Write an example test that the server starts and serves the client with no network
    - File: `test/offline-serve.test.ts`
    - Start the server bound to loopback only and request `/` and the client script
    - _Requirements: 8.5_

- [ ] 13. [Milestone 1] Deployment configuration and README
  - [ ] 13.1 Make the start path host-friendly
    - In `package.json`, add an `engines` field for Node LTS and make sure the build and start scripts use only the environment variables `PORT` and `GHOST_LINE_DATA_FILE` for host settings
    - Verify: `PORT=4000 npm start` listens on 4000
    - _Requirements: 9.2, 9.5, 5.6_

  - [ ] 13.2 Write the README for Milestone 1
    - In `README.md`, document the one-command start, the LAN URL, the environment variables, free-host deployment from the same code, and that persistence on a free web host may not survive a redeploy or restart with the staff laptop as the reference case
    - _Requirements: 9.4, 9.5, 9.6_

- [ ] 14. Checkpoint - Milestone 1 complete
  - Ensure all tests pass, ask the user if questions arise.
  - Confirm that Requirements 1 to 10 are covered before starting Milestone 2.

### Milestone 2

- [ ] 15. [Milestone 2] Handle identity
  - [ ] 15.1 Implement `handleKey`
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

  - [ ] 15.4 Implement client Handle storage and control gating
    - In `src/client/handle.ts`, read and write the Handle in `localStorage`, fill the Handle field on load, use the new Handle for later actions on change, and expose whether the trimmed Handle is empty
    - In `src/client/app.ts`, disable the post control and show a prompt to enter a Handle while it is empty (claim and resolve gating is added in task 22.5)
    - Verify: `npm run build` succeeds
    - _Requirements: 11.1, 11.2, 11.3, 11.4_

- [ ] 16. [Milestone 2] Task state derived from the Timeline
  - [ ] 16.1 Implement `deriveTaskView`
    - In `src/shared/tasks.ts`, define `TaskView` and implement `deriveTaskView(entries, taskId)` as a pure fold: `open`, then the first accepted claim gives `claimed` with Owner, then the first accepted resolve gives `resolved` with Closing_Note
    - Use `handleKey` for Owner comparisons
    - Verify: `npm run build` succeeds
    - _Requirements: 15.1, 15.2, 15.3_

  - [ ]* 16.2 Write property test for Task State Transition Legality
    - File: `test/task-transitions.property.test.ts`
    - **Property 16: Task State Transition Legality**
    - **Validates: Requirements 15.1, 15.3**

  - [ ] 16.3 Add the Task index to `TimelineStore`
    - In `src/server/timeline-store.ts`, maintain a `Map<number, TaskView>` updated on `append` using `deriveTaskView`, and add `taskView(taskId)`
    - No Task_State is stored anywhere except as a derivation
    - Verify: `npm run build` succeeds and existing tests still pass
    - _Requirements: 15.1, 15.2_

- [ ] 17. [Milestone 2] Claim a Task
  - [ ] 17.1 Add claim handling to `AppendQueue`
    - In `src/server/append-queue.ts`, handle `{kind:'claim', author, target}` inside the same critical section, re-deriving the Task from the current store
    - Accept only when the target is an open Task
    - Reject with messages for: unknown Task_Id, not a Task, already resolved, `already claimed by <Owner>` (including a claim by the current Owner), and invalid Handle
    - Use the same `seq` series, write-and-flush-before-ack and `onAccepted` path as posts
    - Verify: `npm run build` succeeds
    - _Requirements: 12.1, 12.2, 12.4, 12.5, 12.6, 12.7, 12.8, 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 16.1, 16.2_

  - [ ] 17.2 Write property test for Claim Decision Correctness and Single Ownership
    - File: `test/claim.property.test.ts`; at least 100 runs; in-memory writer
    - **Property 14: Claim Decision Correctness and Single Ownership**
    - Generate posts with and without the Task flag, and claims from several Handles including case and whitespace variants, in concurrent interleavings
    - Check: a claim is accepted if and only if the target is an open Task; concurrent claims on one Task accept exactly the lowest `seq` and reject the rest with a message naming the Owner; each Task has at most one accepted claim; the Owner equals the Handle of that claim
    - **Validates: Requirements 12.1, 12.2, 12.4, 12.5, 12.6, 13.1, 13.2, 13.3, 13.4, 13.5, 19.1, 19.2, 19.3, 19.4, 19.5**

  - [ ] 17.3 Add `POST /api/claims`
    - In `src/server/router.ts`, add the route using the same body reader and error shape as posts
    - Verify: `npm run build` succeeds
    - _Requirements: 12.1, 12.3, 16.3_

- [ ] 18. [Milestone 2] Resolve a Task
  - [ ] 18.1 Implement `validateClosingNote`
    - In `src/shared/validation.ts`, trim and require 1 to 280 code points; the error names the 280-character limit
    - Verify: `npm run build` succeeds
    - _Requirements: 14.4_

  - [ ]* 18.2 Extend the Field Length and Content Validation property test to the Closing_Note
    - In `test/validation.property.test.ts`
    - **Property 11: Field Length and Content Validation**
    - **Validates: Requirements 12.7, 14.4**

  - [ ] 18.3 Add resolve handling to `AppendQueue`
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

  - [ ] 18.5 Add `POST /api/resolves`
    - In `src/server/router.ts`, add the route using the same body reader and error shape as posts
    - Verify: `npm run build` succeeds
    - _Requirements: 14.1, 14.3, 16.3_

- [ ] 19. [Milestone 2] Replay rules for claim and resolve
  - [ ] 19.1 Add semantic replay checks to `parseDataFile`
    - In `src/server/data-file.ts`, fold each Entry through `deriveTaskView` during parsing and report `malformed` with line number and reason for: a second claim for one Task, a claim or resolve targeting a non-Task, a resolve whose Handle_Key differs from the Owner, and a resolve on an unclaimed Task
    - Incomplete_Tail handling stays unchanged for `claim` and `resolve` Entries
    - Verify: `npm run build` succeeds and existing tests still pass
    - _Requirements: 15.4, 15.6, 16.6_

  - [ ]* 19.2 Extend the Malformed Entry Rejection property test with semantic violations
    - In `test/malformed.property.test.ts`
    - **Property 9: Malformed Entry Rejection**
    - **Validates: Requirements 15.6, 20.4**

- [ ] 20. [Milestone 2] Extend required property tests to claim and resolve
  - [ ] 20.1 Extend the Serialization Round Trip property test
    - In `test/round-trip.property.test.ts`, generate whole valid sequences that include claims and resolves
    - **Property 10: Serialization Round Trip**
    - **Validates: Requirements 6.8, 6.9, 20.5**

  - [ ] 20.2 Extend the Sequence Number Integrity property test
    - In `test/sequence.property.test.ts`, include accepted and rejected claims and resolves
    - **Property 1: Sequence Number Integrity**
    - **Validates: Requirements 16.1, 20.1**

  - [ ] 20.3 Extend the Rejection Leaves State Unchanged property test
    - In `test/rejection.property.test.ts`, include rejected claims and resolves of every rejection reason and a simulated write failure
    - **Property 3: Rejection Leaves State Unchanged**
    - **Validates: Requirements 12.8, 13.6, 14.9, 19.6**

  - [ ] 20.4 Extend the Restart Replay Determinism property test
    - In `test/restart.property.test.ts`, include claims and resolves and compare Task_State, Owner and Closing_Note of every Task before and after the restart
    - **Property 7: Restart Replay Determinism**
    - **Validates: Requirements 15.4, 19.7, 20.1**

  - [ ] 20.5 Extend the Incomplete Tail Recovery property test
    - In `test/tail.property.test.ts`, include `claim` and `resolve` Entries and check the Task_State after startup equals the one derived from the preceding complete Entries
    - **Property 8: Incomplete Tail Recovery**
    - **Validates: Requirements 16.6, 20.3**

  - [ ]* 20.6 Extend the Catch-Up Completeness and Ordering property test
    - In `test/catchup.property.test.ts`, include all three Kinds and check Task_State derived from caught-up Updates equals that of the full Timeline
    - **Property 4: Catch-Up Completeness and Ordering**
    - **Validates: Requirements 16.4, 20.2**

- [ ] 21. Checkpoint - Server side of Milestone 2 complete
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 22. [Milestone 2] Task board in the browser
  - [ ] 22.1 Extend the renderer to claim, resolve and task rows
    - In `src/client/render.ts`, render Claim_Update and Resolve_Update lines (Sequence_Number, Handle, timestamp, target Task_Id, and the Closing_Note for a resolve) and a task-list row from a `TaskView` (Task_Id, text, posting Handle, Task_State, Owner when present, Closing_Note when present)
    - Show the current Task_State on a Task post line
    - Verify: `npm run build` succeeds
    - _Requirements: 1.10, 16.5, 17.1_

  - [ ]* 22.2 Write property test for Rendering Completeness
    - File: `test/render.property.test.ts`
    - **Property 17: Rendering Completeness**
    - **Validates: Requirements 1.9, 1.10, 3.3, 16.3, 16.5, 17.1**

  - [ ] 22.3 Implement the pure task-control decision function
    - In `src/client/controls.ts`, implement `controlsFor(taskView, viewerHandle)` returning one of: CLAIM, RESOLVE with Closing_Note field, Owner text only, or none, using `handleKey` for the owner comparison and requiring a non-empty trimmed viewer Handle for CLAIM
    - Verify: `npm run build` succeeds
    - _Requirements: 11.3, 17.2, 17.3, 17.4, 17.5_

  - [ ]* 22.4 Write property test for Task Control Visibility
    - File: `test/controls.property.test.ts`
    - **Property 18: Task Control Visibility**
    - **Validates: Requirements 11.3, 17.2, 17.3, 17.4, 17.5**

  - [ ] 22.5 Build the task list from the displayed Timeline
    - In `src/client/app.ts` and `public/index.html`, add a task list container and recompute every `TaskView` with `deriveTaskView` whenever the displayed Timeline changes, then render rows and controls with `controlsFor`
    - Re-render when the Handle changes
    - Verify: `npm run build` succeeds
    - _Requirements: 11.3, 15.5, 17.1, 17.6_

  - [ ]* 22.6 Write property test for Client/Server Task-View Consistency
    - File: `test/task-view-consistency.property.test.ts`
    - **Property 5: Client/Server Task-View Consistency**
    - **Validates: Requirements 15.5**

  - [ ] 22.7 Wire the CLAIM and RESOLVE actions
    - In `src/client/app.ts`, send `POST /api/claims` and `POST /api/resolves` with the current Handle (and the Closing_Note for a resolve)
    - Disable the control that started the request while it is in progress
    - Verify: `npm run build` succeeds
    - _Requirements: 12.1, 14.1, 17.7_

  - [ ] 22.8 Show rejection messages in a labelled error region
    - In `src/client/app.ts` and `public/index.html`, display each rejection (for example `already claimed by <Owner>`) in a region labelled `ERROR` within 2 seconds, keep it visible until dismissed or another action is submitted
    - Verify: `npm run build` succeeds
    - _Requirements: 13.7, 13.8, 17.9_

  - [ ] 22.9 Style the task board
    - In `public/style.css`, style task rows, CLAIM and RESOLVE controls and the Closing_Note field with touch targets of at least 44 px by 44 px, an error region with at least 7:1 contrast, and no horizontal scroll at 320 px
    - Verify: `npm run build` copies the stylesheet
    - _Requirements: 17.8, 17.9, 17.10_

  - [ ] 22.10 Add the trusted-network notice to the page
    - In `public/index.html`, add a visible notice that the board runs on a trusted network, has no login and does not verify names
    - Verify: `npm run build` copies the page
    - _Requirements: 18.1, 18.2_

- [ ] 23. [Milestone 2] Documentation and end-to-end tests
  - [ ] 23.1 Add the trust model to the README
    - In `README.md`, state the Trusted_LAN assumption and no authentication, that any person who enters a Handle is treated as that Handle, that a public free-host deployment lets anyone post, claim and resolve under any Handle, and list authentication and per-person authorization as non-goals
    - _Requirements: 18.3, 18.4, 18.5_

  - [ ]* 23.2 Write integration test for claim and resolve over HTTP and SSE
    - File: `test/http-claims.test.ts`; real HTTP with a temp data file
    - Cover: two SSE clients see a claim and a resolve within 2 seconds, two simultaneous claims give one success and one `already claimed by <Owner>`, resolve by a non-Owner is rejected naming the Owner
    - _Requirements: 12.3, 13.3, 13.4, 14.3, 14.5_

- [ ] 24. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP
- Required property tests are Properties 1, 3, 7, 8, 10 (written in Milestone 1 for posts, extended in tasks 20.1 to 20.5) and Property 14 (task 17.2)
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
    { "id": 41, "tasks": ["24"] }
  ]
}
```
