import type { Span } from '@opentelemetry/api';
import { vi } from 'vitest';

import { jsonStringify } from './encoding.js';
import {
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

  it('does nothing when tracing is not active', () => {
    expect(() =>
      recordRequestBodyOnSpan(undefined, { name: 'ada' }, true),
    ).not.toThrow();
  });
});
