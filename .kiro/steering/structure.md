---
inclusion: always
---

# Project Structure

```
ghost-line/
  .kiro/
    specs/ghost-line/     requirements.md, design.md, tasks.md
    steering/             product.md, tech.md, structure.md
    hooks/                agent hooks
  src/
    shared/               code used by both server and browser
      types.ts            Update, PostUpdate, ClaimUpdate, ResolveUpdate, result shapes
      validation.ts       Handle, text, Task flag validators (later: handleKey, Closing_Note)
    server/
      main.ts             startup: port, LAN URLs, error exits, shutdown
      core.ts             createCore: loads the file, builds store, queue and SSE hub
      router.ts           HTTP routes (POST /api/posts, GET /api/events, static fallback)
      body.ts             bounded (4096 byte) JSON body reader
      append-queue.ts     one-at-a-time critical section: validate, write, store, notify
      timeline-store.ts   in-memory ordered Timeline and next Sequence_Number
      data-file.ts        serializeEntry, parseEntry, parseDataFile (pure)
      data-file-io.ts     DataFileWriter (append plus fsync), loadDataFile, StartupError
      sse-hub.ts          SSE streams, catch-up, broadcast, keep-alive
      static.ts           static file server for dist/public
    client/               browser code, compiled to dist/public/client
      app.ts              page wiring (form, timeline, status, errors)
      sse-client.ts       EventSource wrapper with catch-up and status
      timeline.ts         mergeUpdate (ordered, duplicate-free)
      render.ts           pure line rendering, local HH:MM:SS with ISO tooltip
  public/                 index.html, style.css (copied to dist/public)
  scripts/copy-public.mjs copies public/ into dist/public
  test/                   *.test.ts, compiled to dist/test
  data/                   runtime data file (git-ignored)
  dist/                   build output (git-ignored)
  tsconfig.json           server and shared -> dist/server, dist/shared
  tsconfig.client.json    client and shared -> dist/public/client, dist/public/shared
  tsconfig.test.json      test -> dist/test
```

## Rules

- `src/shared` must not import from `src/server` or `src/client`, and must not use Node-only or browser-only APIs.
- `src/client` must not import from `src/server`. Shared types are imported as `import type` so they are erased at compile time.
- Pure logic (serializer, parser, validation, merge, task derivation) is kept apart from I/O so property tests can run it without a server or files.
- Test files are named `test/<topic>.test.ts` or `test/<topic>.property.test.ts`. Tests import compiled paths such as `../server/data-file.js`.
- Static files go in `public/`. Never reference an external URL from `public/` or from client code.
- Milestone 2 adds `src/shared/tasks.ts` (`deriveTaskView`), claim and resolve handling in `append-queue.ts`, `POST /api/claims` and `POST /api/resolves` in `router.ts`, and `src/client/handle.ts`.