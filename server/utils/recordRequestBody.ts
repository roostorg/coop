import { trace, type Span } from '@opentelemetry/api';
import type { RequestHandler } from 'express';

import { jsonStringify } from './encoding.js';

/** Span attribute used when `LOG_REQUEST_BODY=true`. Off unless that value is set. */
export const REQUEST_BODY_SPAN_ATTRIBUTE = 'http.request.body';

/** Keep a traced body small enough to export. The JSON parser allows 50 MB. */
const MAX_REQUEST_BODY_ATTRIBUTE_LENGTH = 8192;
const TRUNCATED_MARK = '…[truncated]';

/** GraphQL mutations carry webhook headers, credentials, and API keys. */
export function isGraphqlRequestPath(url: string): boolean {
  // Express routes ignore case and a trailing slash, so normalize both.
  const pathname = url.split('?')[0].toLowerCase().replace(/\/+$/, '');
  return pathname === '/graphql' || pathname === '/api/v1/graphql';
}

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
 * Off unless `LOG_REQUEST_BODY` is exactly `true`. GraphQL is skipped because
 * those bodies carry credentials and API keys.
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
  const url = req.originalUrl || req.path;
  recordRequestBodyOnSpan(
    trace.getActiveSpan(),
    req.body,
    process.env.LOG_REQUEST_BODY === 'true' &&
      !isGraphqlRequestPath(req.path) &&
      !isGraphqlRequestPath(url),
  );
  next();
};
