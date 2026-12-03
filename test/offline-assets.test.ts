import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCore } from "../server/core.js";
import type { Core } from "../server/core.js";
import { createRouter } from "../server/router.js";

/**
 * Offline-asset scan (Requirements 8.1, 8.2, 8.4).
 *
 * Every file under dist/public is requested from a real server. Each body that
 * is text is scanned for references (HTML attributes, CSS `@import` and
 * `url()`, JS `fetch`, `EventSource`, `WebSocket`, XHR `open` and module
 * imports). A reference is off-origin when it carries any URL scheme or starts
 * with a protocol-relative prefix. The scan is strict: `data:`, `blob:` and
 * `javascript:` are flagged too, because the shipped assets need none of them.
 */

/** One URL-bearing reference found in a text asset. */
export interface Reference {
  /** Where the reference came from, for example `attr:src`, `css-url` or `js-fetch`. */
  kind: string;
  /** The URL as written in the asset (for a template literal, its literal prefix). */
  value: string;
}

/** Kinds whose target is a file the browser downloads, so it must exist on the server. */
const RESOLVABLE_KINDS: ReadonlySet<string> = new Set([
  "attr:src",
  "attr:href",
  "attr:poster",
  "attr:srcset",
  "css-import",
  "css-url",
  "js-import",
]);

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  colon: ":",
  sol: "/",
  bsol: "\\",
  period: ".",
  amp: "&",
  Tab: "",
  NewLine: "",
};

/** Decodes the HTML character references that could disguise a scheme or a slash. */
function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);?/gi, (_m, hex: string) => safeFromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);?/g, (_m, dec: string) => safeFromCodePoint(parseInt(dec, 10)))
    .replace(/&([a-z]+);/gi, (m, name: string) => NAMED_ENTITIES[name] ?? m);
}

function safeFromCodePoint(cp: number): string {
  return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
}

/** The form of a URL that a browser parses: entities decoded, tabs and newlines dropped, edges trimmed. */
function normalizeUrl(raw: string): string {
  return decodeEntities(raw).replace(/[\t\n\r]/g, "").replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, "");
}

/**
 * True when the URL points off the server origin: it has a scheme
 * (`https:`, `ws:`, `data:`, ...) or a protocol-relative prefix (`//host`,
 * and the backslash forms browsers treat the same way).
 */
export function isOffOrigin(rawUrl: string): boolean {
  const url = normalizeUrl(rawUrl);
  if (/^[\\/]{2}/.test(url)) return true;
  return /^[a-z][a-z0-9+.-]*:/i.test(url);
}

/** Pushes `value` when it is not empty. */
function add(found: Reference[], kind: string, value: string | undefined): void {
  if (value !== undefined && normalizeUrl(value) !== "") found.push({ kind, value });
}

const HTML_ATTRIBUTE =
  /\b(src|href|action|formaction|srcset|poster|data|ping|manifest|background|cite)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
const META_REFRESH = /\burl\s*=\s*([^;"'\s]+)/gi;
const CSS_IMPORT = /@import\s+(?:url\(\s*)?(?:"([^"]*)"|'([^']*)'|([^\s"');]+))/gi;
const CSS_URL = /\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gi;
// A string literal argument; for a template literal only the part before `${` is captured.
const JS_STRING = String.raw`(["'\`])([^"'\`$\\]*)`;
const JS_FETCH = new RegExp(String.raw`\bfetch\s*\(\s*${JS_STRING}`, "g");
const JS_CONSTRUCTOR = new RegExp(
  String.raw`\bnew\s+(EventSource|WebSocket|Worker|SharedWorker)\s*\(\s*${JS_STRING}`,
  "g",
);
const JS_XHR_OPEN = new RegExp(String.raw`\.open\s*\(\s*(["'\`])[^"'\`]*\1\s*,\s*${JS_STRING}`, "g");
const JS_DYNAMIC_IMPORT = new RegExp(String.raw`\bimport\s*\(\s*${JS_STRING}`, "g");
const JS_SIDE_EFFECT_IMPORT = /\bimport\s*(["'])([^"']*)\1/g;
const JS_FROM = /\bfrom\s*(["'])([^"']*)\1/g;

/**
 * Finds every URL reference in a text asset. The same scan runs on HTML, CSS and
 * JS (and any other text), so an inline `<style>` or `<script>` is covered and a
 * stylesheet or script cannot hide a reference behind its file type.
 */
export function scanReferences(text: string): Reference[] {
  const found: Reference[] = [];

  for (const m of text.matchAll(HTML_ATTRIBUTE)) {
    const name = (m[1] ?? "").toLowerCase();
    const value = m[2] ?? m[3] ?? m[4] ?? "";
    if (name === "srcset") {
      // "a.png 1x, b.png 2x": the URL is the first token of each candidate.
      for (const candidate of value.split(",")) add(found, "attr:srcset", candidate.trim().split(/\s+/)[0]);
    } else {
      add(found, `attr:${name}`, value);
    }
  }
  // <meta http-equiv="refresh" content="0; url=...">
  for (const m of text.matchAll(/<meta\b[^>]*\bhttp-equiv\s*=\s*["']?refresh[^>]*>/gi)) {
    for (const u of m[0].matchAll(META_REFRESH)) add(found, "meta-refresh", u[1]);
  }

  for (const m of text.matchAll(CSS_IMPORT)) add(found, "css-import", m[1] ?? m[2] ?? m[3]);
  for (const m of text.matchAll(CSS_URL)) add(found, "css-url", m[1] ?? m[2] ?? m[3]);

  for (const m of text.matchAll(JS_FETCH)) add(found, "js-fetch", m[2]);
  for (const m of text.matchAll(JS_CONSTRUCTOR)) add(found, `js-${(m[1] ?? "").toLowerCase()}`, m[3]);
  for (const m of text.matchAll(JS_XHR_OPEN)) add(found, "js-xhr", m[3]);
  for (const m of text.matchAll(JS_DYNAMIC_IMPORT)) add(found, "js-import", m[2]);
  for (const m of text.matchAll(JS_SIDE_EFFECT_IMPORT)) add(found, "js-import", m[2]);
  for (const m of text.matchAll(JS_FROM)) add(found, "js-import", m[2]);

  return found;
}

/** The references in `text` that point off-origin. */
export function findOffOrigin(text: string): Reference[] {
  return scanReferences(text).filter((ref) => isOffOrigin(ref.value));
}

// ---------------------------------------------------------------------------
// Scanner self-checks: the scan must flag known-bad input and pass clean input.
// ---------------------------------------------------------------------------

test("scanner flags off-origin references in synthetic assets", () => {
  const bad: Array<[string, string]> = [
    ['<script src="https://cdn.example.com/x.js"></script>', "https://cdn.example.com/x.js"],
    ['<link rel="stylesheet" href="//fonts.googleapis.com/css">', "//fonts.googleapis.com/css"],
    ["<img src='http://x/y.png'>", "http://x/y.png"],
    ['<form action="https://evil.example/post">', "https://evil.example/post"],
    ['<img srcset="/a.png 1x, https://cdn.example/b.png 2x">', "https://cdn.example/b.png"],
    ["<a href=ftp://host/file>", "ftp://host/file"],
    ['<a href="java&#115;cript:alert(1)">', "java&#115;cript:alert(1)"],
    ['<script src="data:text/javascript,alert(1)"></script>', "data:text/javascript,alert(1)"],
    ["@import url(//fonts.googleapis.com/css);", "//fonts.googleapis.com/css"],
    ['@import "https://x.example/a.css";', "https://x.example/a.css"],
    ["body { background: url('https://x.example/bg.png'); }", "https://x.example/bg.png"],
    ["@font-face { src: url(//cdn.example/f.woff2); }", "//cdn.example/f.woff2"],
    ["fetch('http://x')", "http://x"],
    ['await fetch("https://api.example.com/v1")', "https://api.example.com/v1"],
    ['new EventSource("//evil/api")', "//evil/api"],
    ["new EventSource('https://evil.example/events')", "https://evil.example/events"],
    ["new WebSocket(`wss://evil.example/${id}`)", "wss://evil.example/"],
    ['xhr.open("GET", "http://evil.example/x")', "http://evil.example/x"],
    ['import("https://cdn.example/m.js")', "https://cdn.example/m.js"],
    ['import { a } from "https://cdn.example/m.js";', "https://cdn.example/m.js"],
    ['import "//cdn.example/side.js";', "//cdn.example/side.js"],
    ['<meta http-equiv="refresh" content="0; url=http://evil.example/">', "http://evil.example/"],
  ];
  for (const [text, expected] of bad) {
    const hits = findOffOrigin(text).map((ref) => ref.value);
    assert.ok(hits.includes(expected), `expected ${JSON.stringify(expected)} to be flagged in ${JSON.stringify(text)}, got ${JSON.stringify(hits)}`);
  }
});

test("scanner passes clean synthetic assets and still finds their local references", () => {
  const clean = [
    '<link rel="stylesheet" href="/style.css"><script type="module" src="/client/app.js"></script>',
    '<img src="img/logo.png" srcset="a.png 1x, b.png 2x"><a href="#top">top</a>',
    '<input id="x" data-state="connecting"><form id="f" autocomplete="off">',
    "body { font-family: ui-monospace, monospace; background: url(img/bg.png); } @import 'other.css';",
    "/* Offline only: no @import, no url(), no web fonts. */",
    "fetch('/api/posts', { method: 'POST' }); fetch(url, init);",
    "new EventSource(`/api/events?since=${n}`); new EventSource(url);",
    "new EventSource(`${endpoint}?since=${n}`);",
    'import { a } from "./a.js"; import "../b.js"; const m = await import("./c.js");',
    'const s = "see https://example.com in a plain string, not a reference";',
  ];
  for (const text of clean) {
    assert.deepEqual(findOffOrigin(text), [], `expected no off-origin reference in ${JSON.stringify(text)}`);
  }
  const values = scanReferences(clean[0] as string).map((ref) => ref.value);
  assert.deepEqual(values, ["/style.css", "/client/app.js"]);
  assert.deepEqual(
    scanReferences(clean[1] as string).map((ref) => ref.value),
    ["img/logo.png", "a.png", "b.png", "#top"],
  );
});

test("isOffOrigin separates same-origin paths from schemes and protocol-relative prefixes", () => {
  for (const url of ["http://a", "HTTPS://a", "ws://a", "wss://a", "ftp://a", "data:x", "blob:x", "mailto:a@b", "//a", "\\\\a", "/\\a", "  //a", "ht\ttp://a"]) {
    assert.equal(isOffOrigin(url), true, url);
  }
  for (const url of ["/style.css", "client/app.js", "./a.js", "../a.js", "#frag", "?q=a:b", "a/b:c", "/a//b"]) {
    assert.equal(isOffOrigin(url), false, url);
  }
});

// ---------------------------------------------------------------------------
// Scan of the shipped assets, served by a real server.
// ---------------------------------------------------------------------------

const PUBLIC_DIR = fileURLToPath(new URL("../public/", import.meta.url));

/** Lists files under `dir` as forward-slash paths relative to it. */
async function listFiles(dir: string, prefix = ""): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) files.push(...(await listFiles(dir, rel)));
    else if (entry.isFile()) files.push(rel);
  }
  return files.sort();
}

function toUrlPath(relPath: string): string {
  return "/" + relPath.split("/").map(encodeURIComponent).join("/");
}

function isTextType(contentType: string): boolean {
  return (
    contentType.startsWith("text/") ||
    contentType.includes("json") ||
    contentType.includes("javascript") ||
    contentType.includes("xml") // image/svg+xml
  );
}

let server: Server;
let core: Core;
let tempDir: string;
let origin: string;

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "ghost-line-offline-"));
  core = await createCore({ dataFilePath: join(tempDir, "ghost-line.jsonl"), warn: () => {} });
  // No staticRoot option: the router serves its default, dist/public.
  server = createServer(createRouter(core));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  core?.hub.close();
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (tempDir !== undefined) await rm(tempDir, { recursive: true, force: true });
});

test("every file in dist/public is served by the local server and references nothing off-origin", async () => {
  const files = await listFiles(PUBLIC_DIR);
  for (const required of ["index.html", "style.css", "client/app.js"]) {
    assert.ok(files.includes(required), `dist/public must contain ${required}; found ${JSON.stringify(files)}`);
  }

  const offOrigin: string[] = [];
  const broken: string[] = [];
  let scanned = 0;
  let references = 0;

  for (const file of files) {
    const response = await fetch(origin + toUrlPath(file));
    assert.equal(response.status, 200, `GET ${toUrlPath(file)} must return 200 from the local server`);
    const body = Buffer.from(await response.arrayBuffer());
    const contentType = response.headers.get("content-type") ?? "";
    if (!isTextType(contentType)) continue; // binary asset (font, image): nothing to scan
    scanned += 1;

    const fileUrl = new URL(toUrlPath(file), origin);
    for (const ref of scanReferences(body.toString("utf8"))) {
      references += 1;
      if (isOffOrigin(ref.value)) {
        offOrigin.push(`${file}: ${ref.kind} -> ${ref.value}`);
        continue;
      }
      if (!RESOLVABLE_KINDS.has(ref.kind)) continue;
      const target = new URL(normalizeUrl(ref.value), fileUrl);
      if (target.origin !== origin) {
        offOrigin.push(`${file}: ${ref.kind} -> ${ref.value} (resolves to ${target.origin})`);
        continue;
      }
      if (target.hash !== "" && target.pathname === fileUrl.pathname && target.search === fileUrl.search) continue; // in-page anchor
      const check = await fetch(target, { method: "HEAD" });
      if (check.status !== 200) broken.push(`${file}: ${ref.kind} -> ${ref.value} (HTTP ${check.status})`);
    }
  }

  assert.deepEqual(offOrigin, [], `off-origin references found:\n${offOrigin.join("\n")}`);
  assert.deepEqual(broken, [], `local references that the server does not serve:\n${broken.join("\n")}`);
  // The scan is not vacuous: it read real files and found the page's own references.
  assert.ok(scanned >= 3, `expected to scan at least 3 text files, scanned ${scanned}`);
  assert.ok(references >= 3, `expected at least 3 references (stylesheet, script, imports), found ${references}`);
});
