import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Update } from '../shared/types.js';
import { WRITE_FAILURE_MESSAGE } from './append-queue.js';
import { readJsonBody } from './body.js';
import type { Core } from './core.js';
import { DEFAULT_STATIC_ROOT, serveStatic } from './static.js';

/** A request handler for one method on one path. Errors it throws become a 500. */
export type RouteHandler = (req: IncomingMessage, res: ServerResponse, url: URL) => void | Promise<void>;

/** Handlers for one path, keyed by HTTP method. */
export type MethodTable = Readonly<Record<string, RouteHandler>>;

const JSON_CONTENT_TYPE = 'application/json; charset=utf-8';

/** Sends a JSON response. Does nothing if the response was already started. */
export function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  if (res.headersSent || res.writableEnded) return;
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, {
    'Content-Type': JSON_CONTENT_TYPE,
    'Content-Length': payload.length,
    ...headers,
  });
  res.end(payload);
}

/** Sends `{ "error": message }` with the given status. */
export function sendError(
  res: ServerResponse,
  status: number,
  message: string,
  headers: Record<string, string> = {},
): void {
  sendJson(res, status, { error: message }, headers);
}

/** Maps a rejected action to a status: 500 for a failed Data_File write, 400 for a rule violation. */
export function rejectionStatus(error: string): number {
  return error === WRITE_FAILURE_MESSAGE ? 500 : 400;
}

/** True for a plain JSON object (not null, an array, or a primitive). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads the JSON body of a POST, enforcing the 4096-byte cap (Requirement 1.7).
 * On failure it sends the error response itself and returns `undefined`.
 * An oversize body gets `Connection: close` so the client stops sending.
 */
export async function readActionBody(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<Record<string, unknown> | undefined> {
  const body = await readJsonBody(req);
  if (!body.ok) {
    const headers: Record<string, string> = body.cause === 'too_large' ? { Connection: 'close' } : {};
    sendError(res, body.status, body.error, headers);
    return undefined;
  }
  if (!isRecord(body.value)) {
    sendError(res, 400, 'The request body must be a JSON object');
    return undefined;
  }
  return body.value;
}

/** Accepted and rejected Updates share one reply shape: 200 with the Update, or a 4xx/5xx with `{ error }`. */
export function sendActionResult(
  res: ServerResponse,
  result: { ok: true; update: Update } | { ok: false; error: string },
): void {
  if (result.ok) {
    sendJson(res, 200, result.update);
  } else {
    sendError(res, rejectionStatus(result.error), result.error);
  }
}

/**
 * Parses a Last_Seen_Number from a query value or header. Only a string of
 * decimal digits that is a safe integer counts; anything else (non-numeric,
 * negative, fractional, empty, too large) is treated as 0, a full Catch_Up.
 */
export function parseSinceValue(raw: string | null | undefined): number {
  if (raw === null || raw === undefined) return 0;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return 0;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? value : 0;
}

/**
 * Picks the Last_Seen_Number for an SSE request. `?since=` wins when present
 * (even when invalid, which gives 0); otherwise the `Last-Event-ID` header that
 * a native EventSource sends on reconnect; otherwise 0 (Requirements 4.1, 4.2, 4.3).
 */
export function resolveSince(req: IncomingMessage, url: URL): number {
  const query = url.searchParams.get('since');
  if (query !== null) return parseSinceValue(query);
  const header = req.headers['last-event-id'];
  return parseSinceValue(Array.isArray(header) ? header[0] : header);
}

/**
 * Builds the dispatch table. The static fallback is not a table entry.
 */
function buildRoutes(core: Core): ReadonlyMap<string, MethodTable> {
  const postPost: RouteHandler = async (req, res) => {
    const body = await readActionBody(req, res);
    if (body === undefined) return;
    // `author`, `text` and `task` are passed through unchecked; the queue validates them.
    // Any other field, including `seq`, is ignored (Requirement 2.7).
    const result = await core.queue.enqueue({
      kind: 'post',
      author: body['author'],
      text: body['text'],
      task: body['task'],
    });
    sendActionResult(res, result);
  };

  const postClaim: RouteHandler = async (req, res) => {
    const body = await readActionBody(req, res);
    if (body === undefined) return;
    // The queue validates author and target; other fields, including seq, are ignored.
    const result = await core.queue.enqueue({
      kind: 'claim',
      author: body['author'],
      target: body['target'],
    });
    sendActionResult(res, result);
  };

  const postResolve: RouteHandler = async (req, res) => {
    const body = await readActionBody(req, res);
    if (body === undefined) return;
    // The queue validates author, target and note; other fields, including seq, are ignored.
    const result = await core.queue.enqueue({
      kind: 'resolve',
      author: body['author'],
      target: body['target'],
      note: body['note'],
    });
    sendActionResult(res, result);
  };

  const postAssign: RouteHandler = async (req, res) => {
    const body = await readActionBody(req, res);
    if (body === undefined) return;
    // The queue checks the Manager, author, target and assignee; other fields, including seq, are ignored.
    const result = await core.queue.enqueue({
      kind: 'assign',
      author: body['author'],
      target: body['target'],
      assignee: body['assignee'],
    });
    sendActionResult(res, result);
  };

  const getManager: RouteHandler = (_req, res) => {
    // Reads only the immutable Manager configuration, never the Timeline or the Data_File.
    sendJson(res, 200, { manager: core.manager === null ? null : core.manager.handle });
  };

  const getEvents: RouteHandler = (req, res, url) => {
    // The stream is long-lived: switch off any idle socket timeout so it is not killed.
    req.socket.setTimeout(0);
    core.hub.addStream(res, resolveSince(req, url));
  };

  return new Map<string, MethodTable>([
    ['/api/posts', { POST: postPost }],
    ['/api/claims', { POST: postClaim }],
    ['/api/resolves', { POST: postResolve }],
    ['/api/assigns', { POST: postAssign }],
    ['/api/manager', { GET: getManager }],
    ['/api/events', { GET: getEvents }],
  ]);
}

export interface RouterOptions {
  /** Directory the static fallback serves from. Defaults to `dist/public` next to the compiled server. */
  staticRoot?: string;
}

/** True for `/api` and everything under `/api/`; these never fall through to static files. */
function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/');
}

/**
 * Creates the `http.Server` request handler for the given core.
 *
 * Dispatch is by exact path, then method. A known path with an unsupported
 * method gets 405 with an `Allow` header. An unknown path outside `/api` is
 * served from the static root for `GET` and `HEAD` (Requirement 8.1); any
 * other unknown path gets a 404 JSON error.
 */
export function createRouter(
  core: Core,
  options: RouterOptions = {},
): (req: IncomingMessage, res: ServerResponse) => void {
  const routes = buildRoutes(core);
  const staticRoot = options.staticRoot ?? DEFAULT_STATIC_ROOT;

  const dispatch = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      sendError(res, 400, 'The request URL is not valid');
      return;
    }

    const methods = routes.get(url.pathname);
    const method = req.method ?? '';
    if (methods === undefined) {
      if ((method === 'GET' || method === 'HEAD') && !isApiPath(url.pathname)) {
        await serveStatic(req, res, staticRoot);
      } else {
        sendError(res, 404, 'Not found');
      }
      return;
    }
    const handler = Object.hasOwn(methods, method) ? methods[method] : undefined;
    if (handler === undefined) {
      sendError(res, 405, `Method ${req.method ?? ''} is not allowed here`, {
        Allow: Object.keys(methods).join(', '),
      });
      return;
    }
    await handler(req, res, url);
  };

  return (req, res) => {
    dispatch(req, res).catch((error: unknown) => {
      console.error('Router: unexpected error', error);
      if (res.headersSent) {
        res.destroy();
      } else {
        sendError(res, 500, 'Internal server error');
      }
    });
  };
}
