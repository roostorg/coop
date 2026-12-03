import { trace, type Span } from '@opentelemetry/api';
import type { RequestHandler } from 'express';

import { jsonStringify } from './encoding.js';

/** Span attribute used when `LOG_REQUEST_BODY=true`. Off unless that value is set. */
export const REQUEST_BODY_SPAN_ATTRIBUTE = 'http.request.body';

/** Keep a traced body small enough to export. The JSON parser allows 50 MB. */
const MAX_REQUEST_BODY_ATTRIBUTE_LENGTH = 8192;
const TRUNCATED_MARK = '…[truncated]';

function capRequestBodyAttribute(value: string): string {
  if (value.length <= MAX_REQUEST_BODY_ATTRIBUTE_LENGTH) {
    return value;
  }
  return (
    value.slice(0, MAX_REQUEST_BODY_ATTRIBUTE_LENGTH - TRUNCATED_MARK.length) +
    TRUNCATED_MARK
  );
}

/**
 * Write the parsed request body onto the active span.
 *
 * The Express auto-instrumentation hook never runs: the server is an ES module
 * and `start:trace` loads OpenTelemetry with `node --require`, which only
 * patches CommonJS. Bodies can contain passwords, so this stays off unless
 * `LOG_REQUEST_BODY` is exactly `true`.
 */
export function recordRequestBodyOnSpan(
  span: Span | undefined,
  body: unknown,
  enabled: boolean,
): void {
  if (!enabled || span == null || body === undefined) {
    return;
  }
  span.setAttribute(
    REQUEST_BODY_SPAN_ATTRIBUTE,
    capRequestBodyAttribute(jsonStringify(body)),
  );
}

export const recordRequestBody: RequestHandler = (req, _res, next) => {
  recordRequestBodyOnSpan(
    trace.getActiveSpan(),
    req.body,
    process.env.LOG_REQUEST_BODY === 'true',
  );
  next();
};
