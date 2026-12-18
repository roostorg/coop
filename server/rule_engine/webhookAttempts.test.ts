import { ReadableStream } from 'node:stream/web';

import { isTimeoutError, readResponseBodyPrefix } from './webhookAttempts.js';

function streamOf(chunks: string[], failAfter?: number) {
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (failAfter !== undefined && sent === failAfter) {
        controller.error(new Error('socket hang up'));
        return;
      }
      if (sent >= chunks.length) {
        controller.close();
        return;
      }
      controller.enqueue(new TextEncoder().encode(chunks[sent]));
      sent += 1;
    },
  });
}

describe('readResponseBodyPrefix', () => {
  it('keeps a body that fits, across chunks', async () => {
    expect(await readResponseBodyPrefix(streamOf(['{"err', 'or":1}']))).toEqual(
      { text: '{"error":1}', truncated: false },
    );
  });

  it('keeps a body of exactly the limit without calling it truncated', async () => {
    expect(await readResponseBodyPrefix(streamOf(['abcd']), 4)).toEqual({
      text: 'abcd',
      truncated: false,
    });
  });

  it('cuts a longer body at the limit and stops reading', async () => {
    let pulls = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new TextEncoder().encode('abc'));
      },
    });

    expect(await readResponseBodyPrefix(endless, 5)).toEqual({
      text: 'abcab',
      truncated: true,
    });
    expect(pulls).toBeLessThan(5);
  });

  it('keeps what arrived when the stream fails partway', async () => {
    expect(
      await readResponseBodyPrefix(streamOf(['partial', 'more'], 1)),
    ).toEqual({ text: 'partial', truncated: true });
  });

  it('drops NUL characters', async () => {
    expect(await readResponseBodyPrefix(streamOf(['a\u0000b']))).toEqual({
      text: 'ab',
      truncated: false,
    });
  });

  it('reads a missing body as empty', async () => {
    expect(await readResponseBodyPrefix(undefined)).toEqual({
      text: '',
      truncated: false,
    });
  });
});

describe('isTimeoutError', () => {
  it('recognises abort timeouts and undici timeouts, nothing else', () => {
    expect(isTimeoutError(new DOMException('timed out', 'TimeoutError'))).toBe(
      true,
    );
    expect(
      isTimeoutError(
        new TypeError('fetch failed', {
          cause: Object.assign(new Error('x'), {
            code: 'UND_ERR_HEADERS_TIMEOUT',
          }),
        }),
      ),
    ).toBe(true);
    expect(
      isTimeoutError(
        new TypeError('fetch failed', {
          cause: Object.assign(new Error('x'), { code: 'ECONNREFUSED' }),
        }),
      ),
    ).toBe(false);
    expect(isTimeoutError('TimeoutError')).toBe(false);
  });
});
