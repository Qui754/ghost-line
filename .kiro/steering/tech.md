---
inclusion: always
---

# Tech Stack

- **Runtime:** Node.js LTS (`engines.node` is `>=22`), TypeScript, ES modules (`"type": "module"`).
- **Server:** one small process using only Node built-ins (`http`, `fs`, `os`, `path`, `stream`). No web framework and no database server.
- **Live updates:** Server-Sent Events (`GET /api/events?since=<n>`). The server sends `id: <seq>`, a `retry` hint, `:keep-alive` comments, and a `reset` event when the client is ahead of the server.
- **Browser:** plain HTML, CSS and TypeScript compiled to ES modules. No framework, no bundler, no runtime dependencies.
- **Storage:** an append-only JSON Lines file, one Entry per Update. Default path `data/ghost-line.jsonl`, overridden by `GHOST_LINE_DATA_FILE`. Each append is fsynced before the action is acknowledged. An incomplete last line is skipped with a warning and truncated. A malformed earlier line stops startup with a clear error, and the file is never overwritten.
- **Config:** only the environment variables `PORT` (default 3000) and `GHOST_LINE_DATA_FILE`. The server listens on `0.0.0.0`.
- **Deployment:** the same code runs on the staff laptop and on a free web host (`npm install`, then `npm start`). `typescript` and `@types/node` are in `dependencies` so hosts that skip dev dependencies can still build.

## Commands

- `npm run build` compiles server, shared code and client, and copies `public/` to `dist/public`.
- `npm start` builds, then runs `node dist/server/main.js`.
- `npm test` builds, compiles the tests, and runs `node --test "dist/test/**/*.test.js"`.

## Conventions
- Never write or edit source files through PowerShell or other shell strings (here-strings, `Set-Content`, `[IO.File]::WriteAllText`, `echo >`). The shell expands `${...}`, `$var`, backticks and escapes such as `` `r `` and `` `t ``, which silently corrupts template literals and comments. Always use the file-write or file-edit tool. Shell commands are for running builds, tests and read-only inspection.

- Relative imports must end in `.js` (for example `../server/data-file.js`), including in tests and client code, because the compiled output runs as native ES modules in Node and in the browser.
- Client code never uses `innerHTML` with server data. Use `textContent` or `createElement`.
- Client modules must stay importable from Node: no browser globals at import time.
- Shared validation lives in `src/shared/validation.ts` and is used by the server and the client.
- All writes to the timeline go through `AppendQueue`, one at a time. It assigns the Sequence_Number only after the file write is flushed.

## Testing

- Unit and property tests use `node:test`, `node:assert` and `fast-check`.
- Property tests run at least 100 runs and carry a tag comment: `// Feature: ghost-line, Property N: <title>` and `// **Validates: Requirements ...**`.
- Required property tests: Properties 1 (sequence integrity), 3 (rejection leaves state unchanged), 7 (restart replay), 8 (incomplete tail), 10 (round trip) and 14 (single ownership). Other property tests are optional.
- Fix a failing test by fixing the code, not by weakening the test.