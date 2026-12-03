import type { Readable } from 'node:stream';

/** Largest accepted request body, in bytes (Requirement 1.7). */
export const MAX_BODY_BYTES = 4096;

/** Why a body was rejected. */
export type BodyErrorCause = 'too_large' | 'invalid_json' | 'read_failed';

export type BodyResult =
  | { ok: true; value: unknown }
  | {
      ok: false;
      cause: BodyErrorCause;
      /** HTTP status the router should send: 413 for `too_large`, 400 otherwise. */
      status: 400 | 413;
      /** Human-readable message that states the cause (Requirement 1.7). */
      error: string;
    };

/** A readable request body, optionally carrying headers (an `http.IncomingMessage`). */
export type BodySource = Readable & { headers?: { 'content-length'?: string | undefined } };

function tooLarge(): BodyResult {
  return {
    ok: false,
    cause: 'too_large',
    status: 413,
    error: `The request body is larger than ${MAX_BODY_BYTES} bytes`,
  };
}

function invalidJson(detail: string): BodyResult {
  return {
    ok: false,
    cause: 'invalid_json',
    status: 400,
    error: `The request body is not valid JSON: ${detail}`,
  };
}

function parseJson(bytes: Buffer): BodyResult {
  if (bytes.length === 0) return invalidJson('the body is empty');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return invalidJson('the body is not valid UTF-8');
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return invalidJson('the body could not be parsed');
  }
}

/**
 * Read a request body with a 4096-byte cap and parse it as JSON. The cap counts
 * bytes, not characters. Reading stops as soon as the cap is exceeded: the data
 * listener is removed and the stream is paused, so the rest of the body is never
 * buffered. The caller should then answer 413 and close the connection (send
 * `Connection: close`) so the client stops sending. Never rejects.
 */
export function readJsonBody(source: BodySource, maxBytes: number = MAX_BODY_BYTES): Promise<BodyResult> {
  return new Promise<BodyResult>((resolve) => {
    // A declared length over the cap is rejected without reading anything.
    const declared = Number(source.headers?.['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) {
      source.pause();
      resolve(tooLarge());
      return;
    }

    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const finish = (result: BodyResult, abort: boolean): void => {
      if (settled) return;
      settled = true;
      source.off('data', onData);
      source.off('end', onEnd);
      source.off('error', onError);
      source.off('close', onClose);
      if (abort) source.pause();
      // Keep a no-op error listener so a late stream error cannot crash the process.
      source.on('error', () => {});
      resolve(result);
    };

    const onData = (chunk: Buffer | string): void => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      total += buf.length;
      if (total > maxBytes) {
        chunks.length = 0;
        finish(tooLarge(), true);
        return;
      }
      chunks.push(buf);
    };
    const onEnd = (): void => finish(parseJson(Buffer.concat(chunks, total)), false);
    const onError = (): void =>
      finish({ ok: false, cause: 'read_failed', status: 400, error: 'The request body could not be read' }, false);
    const onClose = (): void => {
      // 'close' without 'end' means the client went away mid-body.
      if (!source.readableEnded) onError();
    };

    source.on('data', onData);
    source.on('end', onEnd);
    source.on('error', onError);
    source.on('close', onClose);
  });
}
