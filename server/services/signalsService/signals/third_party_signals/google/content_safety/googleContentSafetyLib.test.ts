import { vi } from 'vitest';

import { jsonStringify } from '../../../../../../utils/encoding.js';
import { isCoopErrorOfType } from '../../../../../../utils/errors.js';
import { type FetchHTTP } from '../../../../../networkingService/index.js';
import { fetchImage } from './fetchUtils.js';
import {
  getGoogleContentSafetyScores,
  GoogleContentSafetyClient,
} from './googleContentSafetyLib.js';

const tracer = { getActiveSpan: () => undefined } as unknown as Parameters<
  typeof getGoogleContentSafetyScores
>[1];

const MAX_REQUEST_BYTES = 10 * 1024 ** 2;
const SIX_MB_IMAGE = Buffer.alloc(6 * 1024 ** 2, 1);
const EIGHT_MB_IMAGE = Buffer.alloc(8 * 1024 ** 2, 1);

function requestBodyByteLength(image: Buffer) {
  return Buffer.byteLength(
    jsonStringify({ images: [image.toString('base64')] }),
  );
}

function arrayBufferFrom(image: Buffer) {
  return image.buffer.slice(
    image.byteOffset,
    image.byteOffset + image.byteLength,
  );
}

describe('fetchImage', () => {
  it('downloads with a 25mb cap', async () => {
    const fetchHTTP = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      body: Uint8Array.from([1, 2, 3]).buffer,
    }) as unknown as FetchHTTP;

    await fetchImage(fetchHTTP, 'https://example.test/image.png', 1_000);

    expect(fetchHTTP).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://example.test/image.png',
        maxResponseSize: '25mb',
      }),
    );
  });
});

describe('GoogleContentSafetyClient.classifyImages', () => {
  it('sends a 6MB image whose JSON body is within 10MB', async () => {
    expect(requestBodyByteLength(SIX_MB_IMAGE)).toBeLessThanOrEqual(
      MAX_REQUEST_BYTES,
    );

    const fetchHTTP = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      body: { reviewPriorities: ['LOW'], model_version: 'test' },
    }) as unknown as FetchHTTP;

    const client = new GoogleContentSafetyClient({
      apiKey: 'test-key',
      fetchHTTP,
    });

    await expect(client.classifyImages([SIX_MB_IMAGE])).resolves.toEqual([
      'LOW',
    ]);
    expect(fetchHTTP).toHaveBeenCalledTimes(1);
  });

  it('rejects an 8MB image whose JSON body exceeds 10MB before calling the API', async () => {
    expect(requestBodyByteLength(EIGHT_MB_IMAGE)).toBeGreaterThan(
      MAX_REQUEST_BYTES,
    );

    const fetchHTTP = vi.fn() as unknown as FetchHTTP;
    const client = new GoogleContentSafetyClient({
      apiKey: 'test-key',
      fetchHTTP,
    });

    await expect(client.classifyImages([EIGHT_MB_IMAGE])).rejects.toSatisfy(
      (error) =>
        isCoopErrorOfType(error, 'SignalPermanentError') &&
        error.title === 'Request too large',
    );
    expect(fetchHTTP).not.toHaveBeenCalled();
  });
});

describe('getGoogleContentSafetyScores', () => {
  it('classifies a 6MB image', async () => {
    const fetchHTTP = vi
      .fn()
      .mockImplementation(async (query: { method: string }) => {
        if (query.method === 'get') {
          return {
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'image/png' }),
            body: arrayBufferFrom(SIX_MB_IMAGE),
          };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          body: { reviewPriorities: ['MEDIUM'], model_version: 'test' },
        };
      }) as unknown as FetchHTTP;

    await expect(
      getGoogleContentSafetyScores(fetchHTTP, tracer, {
        apiKey: 'test-key',
        imageUrl: 'https://example.test/six-mb.png',
      }),
    ).resolves.toEqual(['MEDIUM']);

    expect(fetchHTTP).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'get',
        maxResponseSize: '25mb',
      }),
    );
    expect(fetchHTTP).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'post' }),
    );
  });

  it('maps a download over the 25mb cap to a permanent too-large error', async () => {
    const tooLarge = Object.assign(new Error('body too large'), {
      name: 'ResponseExceededMaxSizeError',
    });
    const fetchHTTP = vi
      .fn()
      .mockRejectedValue(tooLarge) as unknown as FetchHTTP;

    await expect(
      getGoogleContentSafetyScores(fetchHTTP, tracer, {
        apiKey: 'test-key',
        imageUrl: 'https://example.test/huge.png',
      }),
    ).rejects.toSatisfy(
      (error) =>
        isCoopErrorOfType(error, 'SignalPermanentError') &&
        error.title === 'Response too large',
    );
  });

  it('does not call Google when the downloaded image makes the JSON body too large', async () => {
    const fetchHTTP = vi
      .fn()
      .mockImplementation(async (query: { method: string }) => {
        if (query.method === 'get') {
          return {
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'image/png' }),
            body: arrayBufferFrom(EIGHT_MB_IMAGE),
          };
        }
        throw new Error('Google should not be called for an oversized request');
      }) as unknown as FetchHTTP;

    await expect(
      getGoogleContentSafetyScores(fetchHTTP, tracer, {
        apiKey: 'test-key',
        imageUrl: 'https://example.test/eight-mb.png',
      }),
    ).rejects.toSatisfy(
      (error) =>
        isCoopErrorOfType(error, 'SignalPermanentError') &&
        error.title === 'Request too large',
    );

    expect(fetchHTTP).toHaveBeenCalledTimes(1);
    expect(fetchHTTP).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'get' }),
    );
  });
});
