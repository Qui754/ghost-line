import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The directory the compiled browser assets are served from. It is resolved
 * from this module's own location (`dist/server/static.js` -> `dist/public`),
 * so it does not depend on the working directory.
 */
export const DEFAULT_STATIC_ROOT: string = fileURLToPath(new URL('../public', import.meta.url));

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

const FALLBACK_CONTENT_TYPE = 'application/octet-stream';

/** Filesystem error codes that mean "no such file here", as opposed to a server fault. */
const NOT_FOUND_CODES: ReadonlySet<string> = new Set(['ENOENT', 'ENOTDIR', 'EISDIR', 'ENAMETOOLONG', 'EINVAL']);

/** Returns the Content-Type for a file path, chosen by its extension. */
export function contentTypeFor(filePath: string): string {
  return CONTENT_TYPES[extname(filePath).toLowerCase()] ?? FALLBACK_CONTENT_TYPE;
}

type PathResult = { ok: true; segments: string[] } | { ok: false };

/**
 * Turns the raw request target into path segments relative to the static root.
 *
 * Works on the raw `req.url`, not on a parsed `URL`, because the URL parser
 * silently folds `/%2e%2e/` into `/..` and then drops it. The path is
 * percent-decoded once, then rejected if it contains a NUL byte, a backslash,
 * a colon (Windows drive and stream syntax) or a `..` segment. A path ending
 * in `/` maps to `index.html` in that directory.
 */
export function parseStaticPath(rawTarget: string): PathResult {
  if (!rawTarget.startsWith('/')) return { ok: false };
  const end = rawTarget.search(/[?#]/);
  const rawPath = end === -1 ? rawTarget : rawTarget.slice(0, end);

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return { ok: false };
  }
  if (decoded.includes('\0') || decoded.includes('\\') || decoded.includes(':')) return { ok: false };

  const segments = decoded.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (segments.includes('..')) return { ok: false };
  if (decoded.endsWith('/')) segments.push('index.html');
  return { ok: true, segments };
}

/** True when `candidate` is `root` itself or lies inside it. Both must be absolute. */
function isInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function sendStaticError(res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}): void {
  if (res.headersSent || res.writableEnded) return;
  const payload = Buffer.from(JSON.stringify({ error: message }), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length,
    ...headers,
  });
  res.end(payload);
}

/**
 * Serves one `GET` or `HEAD` request from `root`.
 *
 * - 400 for a path that is malformed or tries to leave the root
 * - 404 for a missing file, a directory, or a symlink that points outside the root
 * - 405 (with `Allow`) for any method other than `GET` and `HEAD`
 *
 * Responses carry `Cache-Control: no-cache` so a rebuilt client is not stale.
 */
export async function serveStatic(req: IncomingMessage, res: ServerResponse, root: string): Promise<void> {
  const method = req.method ?? '';
  if (method !== 'GET' && method !== 'HEAD') {
    sendStaticError(res, 405, `Method ${method} is not allowed here`, { Allow: 'GET, HEAD' });
    return;
  }

  const parsed = parseStaticPath(req.url ?? '/');
  if (!parsed.ok) {
    sendStaticError(res, 400, 'The request path is not valid');
    return;
  }

  const absoluteRoot = resolve(root);
  const candidate = resolve(absoluteRoot, ...parsed.segments);
  if (!isInside(absoluteRoot, candidate)) {
    sendStaticError(res, 400, 'The request path is not valid');
    return;
  }

  try {
    // Resolve symlinks so a link inside the root cannot lead out of it.
    const realRoot = await realpath(absoluteRoot);
    const realFile = await realpath(candidate);
    if (!isInside(realRoot, realFile)) {
      sendStaticError(res, 404, 'Not found');
      return;
    }
    const info = await stat(realFile);
    if (!info.isFile()) {
      sendStaticError(res, 404, 'Not found');
      return;
    }

    const headers = {
      'Content-Type': contentTypeFor(realFile),
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    };
    if (method === 'HEAD') {
      res.writeHead(200, { ...headers, 'Content-Length': info.size });
      res.end();
      return;
    }
    const body = await readFile(realFile);
    res.writeHead(200, { ...headers, 'Content-Length': body.length });
    res.end(body);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== undefined && NOT_FOUND_CODES.has(code)) {
      sendStaticError(res, 404, 'Not found');
      return;
    }
    throw error;
  }
}
