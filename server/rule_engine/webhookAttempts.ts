import { type ReadableStream } from 'node:stream/web';

import { bodyCancellationReason } from '../services/networkingService/index.js';

/** How much of a failed attempt's response body is kept. */
export const MAX_STORED_RESPONSE_BYTES = 64 * 1024;

export type WebhookAttemptOutcome =
  'success' | 'http_error' | 'network_error' | 'timeout';

/** One HTTP attempt of an action's webhook call. */
export type WebhookAttempt = {
  /** 1 for the first call, 2 for the first retry, ... */
  attempt: number;
  startedAt: Date;
  /** Until the response headers arrived or the call failed. */
  durationMs: number;
  outcome: WebhookAttemptOutcome;
  responseStatus?: number;
  responseContentType?: string;
  retryAfter?: string;
  error?: string;
  /** Failed attempts only, cut to {@link MAX_STORED_RESPONSE_BYTES}. */
  responseBody?: string;
  responseBodyTruncated?: boolean;
};

const TIMEOUT_ERROR_CODES = new Set([
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

export function isTimeoutError(e: unknown): boolean {
  if (!(e instanceof Error)) {
    return false;
  }
  const cause = e.cause as { name?: unknown; code?: unknown } | undefined;
  return (
    e.name === 'TimeoutError' ||
    cause?.name === 'TimeoutError' ||
    (typeof cause?.code === 'string' && TIMEOUT_ERROR_CODES.has(cause.code))
  );
}

/**
 * Reads at most `maxBytes` of a response body as UTF-8 text and cancels the
 * rest, so a large error page can't use up memory. A body that fails mid-read
 * keeps what arrived and counts as truncated.
 */
export async function readResponseBodyPrefix(
  body: ReadableStream | null | undefined,
  maxBytes = MAX_STORED_RESPONSE_BYTES,
): Promise<{ text: string; truncated: boolean }> {
  if (body == null) {
    return { text: '', truncated: false };
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    for (;;) {
      const { done, value } = (await reader.read()) as {
        done: boolean;
        value?: Uint8Array;
      };
      if (done || value === undefined) {
        break;
      }
      chunks.push(value);
      total += value.byteLength;
      if (total > maxBytes) {
        truncated = true;
        await reader.cancel(bodyCancellationReason).catch(() => {});
        break;
      }
    }
  } catch {
    truncated = true;
  } finally {
    reader.releaseLock();
  }
  const bytes = Buffer.concat(chunks).subarray(0, maxBytes);
  return {
    // NUL can't be shown and some stores reject it.
    text: new TextDecoder('utf-8').decode(bytes).replaceAll('\u0000', ''),
    truncated,
  };
}
