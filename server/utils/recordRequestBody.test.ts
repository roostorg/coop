import type { Span } from '@opentelemetry/api';
import { vi } from 'vitest';

import { jsonStringify } from './encoding.js';
import {
  isGraphqlRequestPath,
  recordRequestBodyOnSpan,
  REQUEST_BODY_SPAN_ATTRIBUTE,
} from './recordRequestBody.js';

function recordingSpan() {
  const setAttribute = vi.fn();
  const span = { setAttribute } as unknown as Span;
  return { span, setAttribute };
}

describe('recordRequestBodyOnSpan', () => {
  it('does not record a body when the flag is off', () => {
    const { span, setAttribute } = recordingSpan();
    recordRequestBodyOnSpan(span, { password: 'secret' }, false);
    expect(setAttribute).not.toHaveBeenCalled();
  });

  it('records a synthetic body when the flag is on', () => {
    const { span, setAttribute } = recordingSpan();
    const body = { name: 'ada' };
    recordRequestBodyOnSpan(span, body, true);
    expect(setAttribute).toHaveBeenCalledWith(
      REQUEST_BODY_SPAN_ATTRIBUTE,
      jsonStringify(body),
    );
  });

  it('skips a request that has no body', () => {
    const { span, setAttribute } = recordingSpan();
    recordRequestBodyOnSpan(span, undefined, true);
    expect(setAttribute).not.toHaveBeenCalled();
  });

  it('truncates a body that would be too large to export', () => {
    const { span, setAttribute } = recordingSpan();
    recordRequestBodyOnSpan(span, { blob: 'x'.repeat(20_000) }, true);
    const recorded = setAttribute.mock.calls[0]?.[1];
    expect(typeof recorded).toBe('string');
    expect(recorded.length).toBeLessThanOrEqual(8192);
    expect(recorded.endsWith('…[truncated]')).toBe(true);
  });

  it.each([
    '/graphql',
    '/api/v1/graphql',
    '/api/v1/graphql?op=Save',
    '/api/v1/graphql/',
    '/API/V1/GraphQL',
  ])('treats %s as a GraphQL path', (url) => {
    expect(isGraphqlRequestPath(url)).toBe(true);
  });

  it('does not treat a REST path as GraphQL', () => {
    expect(isGraphqlRequestPath('/api/v1/items')).toBe(false);
  });

  it('does nothing when tracing is not active', () => {
    expect(() =>
      recordRequestBodyOnSpan(undefined, { name: 'ada' }, true),
    ).not.toThrow();
  });
});
