import { ScalarTypes } from '@roostorg/coop-types';
import { Headers } from 'undici';
import { vi } from 'vitest';

import { jsonStringify } from '../../../../../../utils/encoding.js';
import type SafeTracer from '../../../../../../utils/SafeTracer.js';
import {
  type CoopRequestQuery,
  type CoopResponse,
  type FetchHTTP,
  type HandleResponseBody,
} from '../../../../../networkingService/index.js';
import {
  getGoogleContentSafetyScores,
  GOOGLE_CONTENT_SAFETY_PRIORITIES,
  GoogleContentSafetyClient,
  runGoogleContentSafetyImpl,
} from './googleContentSafetyLib.js';

/**
 * Narrow unit tests for the GoogleContentSafety lib file.
 */
describe('GoogleContentSafetyClient class', () => {
  it('should throw an error when the API key is empty in the constructor', () => {
    const fetchHTTPMock = vi.fn<FetchHTTP>();
    const fetchHTTP: FetchHTTP = async <T extends HandleResponseBody>(
      query: CoopRequestQuery<T>,
    ): Promise<CoopResponse<T>> =>
      fetchHTTPMock(query) as Promise<CoopResponse<T>>;

    expect(
      () =>
        new GoogleContentSafetyClient({
          apiKey: '',
          fetchHTTP,
          googleContentSafetyMediaType: ScalarTypes['IMAGE'],
        }),
    ).toThrow('Google Content Safety API key is required.');
    expect(fetchHTTPMock).not.toHaveBeenCalled();
  });
  it('should appropriately construct the GoogleContentSafetyClient instance', () => {
    const fetchHTTPMock = vi.fn<FetchHTTP>();
    const fetchHTTP: FetchHTTP = async <T extends HandleResponseBody>(
      query: CoopRequestQuery<T>,
    ): Promise<CoopResponse<T>> =>
      fetchHTTPMock(query) as Promise<CoopResponse<T>>;

    const client = new GoogleContentSafetyClient({
      apiKey: 'valid-api-key',
      fetchHTTP,
      googleContentSafetyMediaType: ScalarTypes['IMAGE'],
    });

    expect(client).toBeInstanceOf(GoogleContentSafetyClient);
    expect(fetchHTTPMock).not.toHaveBeenCalled();
    expect(client['apiKey']).toBe('valid-api-key');
    expect(client['googleContentSafetyMediaType']).toBe(ScalarTypes['IMAGE']);
  });
  it('should appropriately send the classification request', async () => {
    const apiKey = 'test-api-key';
    const imageBytes = Buffer.from([0x00, 0x01, 0xfe, 0xff]);
    const fetchHTTPMock = vi.fn<FetchHTTP>().mockResolvedValueOnce({
      status: 200,
      ok: true,
      headers: new Headers(),
      body: {
        reviewPriorities: ['MEDIUM'],
        model_version: 'test-model',
      },
    });
    const fetchHTTP: FetchHTTP = async <T extends HandleResponseBody>(
      query: CoopRequestQuery<T>,
    ): Promise<CoopResponse<T>> =>
      fetchHTTPMock(query) as Promise<CoopResponse<T>>;

    const client = new GoogleContentSafetyClient({
      apiKey,
      fetchHTTP,
      googleContentSafetyMediaType: ScalarTypes['IMAGE'],
    });

    const result = await client.classify([imageBytes]);

    expect(result).toEqual(['MEDIUM']);
    expect(fetchHTTPMock).toHaveBeenCalledTimes(1);
    expect(fetchHTTPMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: `https://contentsafety.googleapis.com/v1beta1/images:classify?key=${apiKey}`,
        method: 'post',
        handleResponseBody: 'as-json',
        body: jsonStringify({ images: [imageBytes.toString('base64')] }),
      }),
    );
  });
  it('should base64-encode a Uint8Array material the same way as a Buffer', async () => {
    const apiKey = 'test-api-key';
    const imageBytes = new Uint8Array([0x00, 0x01, 0xfe, 0xff]);
    const fetchHTTPMock = vi.fn<FetchHTTP>().mockResolvedValueOnce({
      status: 200,
      ok: true,
      headers: new Headers(),
      body: {
        reviewPriorities: ['VERY_LOW'],
        model_version: 'test-model',
      },
    });
    const fetchHTTP: FetchHTTP = async <T extends HandleResponseBody>(
      query: CoopRequestQuery<T>,
    ): Promise<CoopResponse<T>> =>
      fetchHTTPMock(query) as Promise<CoopResponse<T>>;

    const client = new GoogleContentSafetyClient({
      apiKey,
      fetchHTTP,
      googleContentSafetyMediaType: ScalarTypes['IMAGE'],
    });

    const result = await client.classify([imageBytes]);

    expect(result).toEqual(['VERY_LOW']);
    expect(fetchHTTPMock).toHaveBeenCalledWith(
      expect.objectContaining({
        body: jsonStringify({
          images: [Buffer.from(imageBytes).toString('base64')],
        }),
      }),
    );
  });
  // Not currently used: signals send one media item per request. This covers the list input classify accepts.
  it('should send multiple materials in one request and return a priority for each', async () => {
    const apiKey = 'test-api-key';
    const firstImage = Buffer.from([0x01, 0x02]);
    const secondImage = Buffer.from([0x03, 0x04]);
    const fetchHTTPMock = vi.fn<FetchHTTP>().mockResolvedValueOnce({
      status: 200,
      ok: true,
      headers: new Headers(),
      body: {
        reviewPriorities: ['LOW', 'HIGH'],
        model_version: 'test-model',
      },
    });
    const fetchHTTP: FetchHTTP = async <T extends HandleResponseBody>(
      query: CoopRequestQuery<T>,
    ): Promise<CoopResponse<T>> =>
      fetchHTTPMock(query) as Promise<CoopResponse<T>>;

    const client = new GoogleContentSafetyClient({
      apiKey,
      fetchHTTP,
      googleContentSafetyMediaType: ScalarTypes['IMAGE'],
    });

    const result = await client.classify([firstImage, secondImage]);

    expect(result).toEqual(['LOW', 'HIGH']);
    expect(fetchHTTPMock).toHaveBeenCalledTimes(1);
    expect(fetchHTTPMock).toHaveBeenCalledWith(
      expect.objectContaining({
        body: jsonStringify({
          images: [
            firstImage.toString('base64'),
            secondImage.toString('base64'),
          ],
        }),
      }),
    );
  });
  it('should appropriately send the video classification request', async () => {
    const apiKey = 'test-api-key';
    const videoBytes = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74]);
    const fetchHTTPMock = vi.fn<FetchHTTP>().mockResolvedValueOnce({
      status: 200,
      ok: true,
      headers: new Headers(),
      body: {
        reviewPriorities: ['LOW'],
        model_version: 'test-model',
      },
    });
    const fetchHTTP: FetchHTTP = async <T extends HandleResponseBody>(
      query: CoopRequestQuery<T>,
    ): Promise<CoopResponse<T>> =>
      fetchHTTPMock(query) as Promise<CoopResponse<T>>;

    const client = new GoogleContentSafetyClient({
      apiKey,
      fetchHTTP,
      googleContentSafetyMediaType: ScalarTypes['VIDEO'],
    });

    const result = await client.classify([videoBytes]);

    expect(result).toEqual(['LOW']);
    expect(fetchHTTPMock).toHaveBeenCalledTimes(1);
    expect(fetchHTTPMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: `https://contentsafety.googleapis.com/v1beta1/videos:classify?key=${apiKey}`,
        method: 'post',
        handleResponseBody: 'as-json',
        body: jsonStringify({ videos: [videoBytes.toString('base64')] }),
      }),
    );
  });
  it('should throw when the classification API responds with an error', async () => {
    const apiKey = 'test-api-key';
    const imageBytes = Buffer.from([0x00, 0x01]);
    const fetchHTTPMock = vi.fn<FetchHTTP>().mockResolvedValueOnce({
      status: 503,
      ok: false,
      headers: new Headers(),
      body: { error: 'unavailable' },
    });
    const fetchHTTP: FetchHTTP = async <T extends HandleResponseBody>(
      query: CoopRequestQuery<T>,
    ): Promise<CoopResponse<T>> =>
      fetchHTTPMock(query) as Promise<CoopResponse<T>>;

    const client = new GoogleContentSafetyClient({
      apiKey,
      fetchHTTP,
      googleContentSafetyMediaType: ScalarTypes['IMAGE'],
    });

    await expect(client.classify([imageBytes])).rejects.toThrow(
      'Google Content Safety API Error: Google Content Safety API request failed with status 503',
    );
    expect(fetchHTTPMock).toHaveBeenCalledTimes(1);
  });
  it('should throw when the classification API returns an unexpected format', async () => {
    const apiKey = 'test-api-key';
    const imageBytes = Buffer.from([0x00, 0x01]);
    const fetchHTTPMock = vi.fn<FetchHTTP>().mockResolvedValueOnce({
      status: 200,
      ok: true,
      headers: new Headers(),
      body: { model_version: 'test-model' },
    });
    const fetchHTTP: FetchHTTP = async <T extends HandleResponseBody>(
      query: CoopRequestQuery<T>,
    ): Promise<CoopResponse<T>> =>
      fetchHTTPMock(query) as Promise<CoopResponse<T>>;

    const client = new GoogleContentSafetyClient({
      apiKey,
      fetchHTTP,
      googleContentSafetyMediaType: ScalarTypes['IMAGE'],
    });

    await expect(client.classify([imageBytes])).rejects.toThrow(
      'Google Content Safety API Error: Google Content Safety API returned unexpected format',
    );
    expect(fetchHTTPMock).toHaveBeenCalledTimes(1);
  });
  it('should throw when the classification API responds with an empty body', async () => {
    const apiKey = 'test-api-key';
    const imageBytes = Buffer.from([0x00, 0x01]);
    const fetchHTTPMock = vi.fn<FetchHTTP>().mockResolvedValueOnce({
      status: 200,
      ok: true,
      headers: new Headers(),
      body: null,
    });
    const fetchHTTP: FetchHTTP = async <T extends HandleResponseBody>(
      query: CoopRequestQuery<T>,
    ): Promise<CoopResponse<T>> =>
      fetchHTTPMock(query) as Promise<CoopResponse<T>>;

    const client = new GoogleContentSafetyClient({
      apiKey,
      fetchHTTP,
      googleContentSafetyMediaType: ScalarTypes['IMAGE'],
    });

    await expect(client.classify([imageBytes])).rejects.toThrow(
      'Google Content Safety API Error: Google Content Safety API returned unexpected format',
    );
  });
  it('should default the classification request timeout to 10 seconds', async () => {
    const fetchHTTPMock = vi.fn<FetchHTTP>().mockResolvedValueOnce({
      status: 200,
      ok: true,
      headers: new Headers(),
      body: { reviewPriorities: ['LOW'] },
    });
    const fetchHTTP: FetchHTTP = async <T extends HandleResponseBody>(
      query: CoopRequestQuery<T>,
    ): Promise<CoopResponse<T>> =>
      fetchHTTPMock(query) as Promise<CoopResponse<T>>;

    const client = new GoogleContentSafetyClient({
      apiKey: 'test-api-key',
      fetchHTTP,
      googleContentSafetyMediaType: ScalarTypes['IMAGE'],
    });

    await client.classify([Buffer.from([0x00])]);

    expect(fetchHTTPMock).toHaveBeenCalledWith(
      expect.objectContaining({ timeoutMs: 10_000 }),
    );
  });
  it('should pass a configured timeout through to the classification request', async () => {
    const fetchHTTPMock = vi.fn<FetchHTTP>().mockResolvedValueOnce({
      status: 200,
      ok: true,
      headers: new Headers(),
      body: { reviewPriorities: ['LOW'] },
    });
    const fetchHTTP: FetchHTTP = async <T extends HandleResponseBody>(
      query: CoopRequestQuery<T>,
    ): Promise<CoopResponse<T>> =>
      fetchHTTPMock(query) as Promise<CoopResponse<T>>;

    const client = new GoogleContentSafetyClient({
      apiKey: 'test-api-key',
      fetchHTTP,
      timeoutMs: 2_500,
      googleContentSafetyMediaType: ScalarTypes['IMAGE'],
    });

    await client.classify([Buffer.from([0x00])]);

    expect(fetchHTTPMock).toHaveBeenCalledWith(
      expect.objectContaining({ timeoutMs: 2_500 }),
    );
  });
  it('should rethrow a non-Error failure from the classification request unchanged', async () => {
    const apiKey = 'test-api-key';
    const imageBytes = Buffer.from([0x00, 0x01]);
    const fetchHTTPMock = vi
      .fn<FetchHTTP>()
      .mockRejectedValueOnce('unknown failure');
    const fetchHTTP: FetchHTTP = async <T extends HandleResponseBody>(
      query: CoopRequestQuery<T>,
    ): Promise<CoopResponse<T>> =>
      fetchHTTPMock(query) as Promise<CoopResponse<T>>;

    const client = new GoogleContentSafetyClient({
      apiKey,
      fetchHTTP,
      googleContentSafetyMediaType: ScalarTypes['IMAGE'],
    });

    await expect(client.classify([imageBytes])).rejects.toBe('unknown failure');
    expect(fetchHTTPMock).toHaveBeenCalledTimes(1);
  });
});

describe('runGoogleContentSafetyImpl', () => {
  it('should throw an error if API credentials are missing', async () => {
    const getGoogleContentSafetyCredentials = vi.fn().mockResolvedValue(null);
    const input = {
      value: {
        type: ScalarTypes['IMAGE'],
        value: { url: 'http://example.com' },
      },
      matchingValues: undefined,
      actionPenalties: undefined,
      orgId: 'org1',
    };
    const getGoogleContentSafetyScores = vi.fn();

    await expect(
      runGoogleContentSafetyImpl(
        getGoogleContentSafetyCredentials,
        input,
        getGoogleContentSafetyScores,
      ),
    ).rejects.toThrow('Missing API credentials');
  });
  it('should throw an error if Google Content Safety API returns empty results', async () => {
    const getGoogleContentSafetyCredentials = vi
      .fn()
      .mockResolvedValue({ apiKey: 'test-api-key' });
    const input = {
      value: {
        type: ScalarTypes['IMAGE'],
        value: { url: 'http://example.com' },
      },
      matchingValues: undefined,
      actionPenalties: undefined,
      orgId: 'org1',
    };
    const getGoogleContentSafetyScores = vi.fn().mockResolvedValue([]);

    await expect(
      runGoogleContentSafetyImpl(
        getGoogleContentSafetyCredentials,
        input,
        getGoogleContentSafetyScores,
      ),
    ).rejects.toThrow('Empty Google Content Safety API results');
  });
  it('should appropriately return the first priority and output type', async () => {
    const getGoogleContentSafetyCredentials = vi
      .fn()
      .mockResolvedValue({ apiKey: 'test-api-key' });
    const input = {
      value: {
        type: ScalarTypes['IMAGE'],
        value: { url: 'http://example.com' },
      },
      matchingValues: undefined,
      actionPenalties: undefined,
      orgId: 'org1',
    };
    const getGoogleContentSafetyScores = vi
      .fn()
      .mockResolvedValue([{ priority: 'HIGH' }]);

    const result = await runGoogleContentSafetyImpl(
      getGoogleContentSafetyCredentials,
      input,
      getGoogleContentSafetyScores,
    );

    expect(result).toEqual({
      score: { priority: 'HIGH' },
      outputType: {
        scalarType: ScalarTypes.STRING,
        enum: GOOGLE_CONTENT_SAFETY_PRIORITIES,
        ordered: true,
      },
    });
  });
});

describe('getGoogleContentSafetyScores', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should fetch media, and return Google Content Safety scores', async () => {
    const mediaUrl = 'https://example.com/image.png';
    const mediaBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const fetchHTTPMock = vi.fn<FetchHTTP>().mockResolvedValueOnce({
      status: 200,
      ok: true,
      headers: new Headers(),
      body: mediaBytes.buffer,
    });
    const fetchHTTP: FetchHTTP = async <T extends HandleResponseBody>(
      query: CoopRequestQuery<T>,
    ): Promise<CoopResponse<T>> =>
      fetchHTTPMock(query) as Promise<CoopResponse<T>>;
    const tracer = {
      getActiveSpan: () => undefined,
    } as unknown as SafeTracer;
    const classifySpy = vi
      .spyOn(GoogleContentSafetyClient.prototype, 'classify')
      .mockResolvedValueOnce(['MEDIUM']);

    const result = await getGoogleContentSafetyScores(
      fetchHTTP,
      tracer,
      ScalarTypes['IMAGE'],
      { apiKey: 'test-api-key', mediaUrl },
    );

    expect(result).toEqual(['MEDIUM']);
    expect(fetchHTTPMock).toHaveBeenCalledTimes(1);
    expect(fetchHTTPMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: mediaUrl,
        method: 'get',
        isUntrustedUrl: true,
        timeoutMs: 10_000,
        handleResponseBody: 'as-array-buffer',
      }),
    );
    expect(classifySpy).toHaveBeenCalledTimes(1);
    expect(classifySpy).toHaveBeenCalledWith([Buffer.from(mediaBytes)]);
  });

  it('should wrap an error from fetching media and not classify', async () => {
    const mediaUrl = 'https://example.com/image.png';
    const fetchHTTPMock = vi.fn<FetchHTTP>().mockResolvedValueOnce({
      status: 500,
      ok: false,
      headers: new Headers({ 'content-type': 'text/html' }),
      body: undefined,
    });
    const fetchHTTP: FetchHTTP = async <T extends HandleResponseBody>(
      query: CoopRequestQuery<T>,
    ): Promise<CoopResponse<T>> =>
      fetchHTTPMock(query) as Promise<CoopResponse<T>>;
    const tracer = {
      getActiveSpan: () => undefined,
    } as unknown as SafeTracer;
    const classifySpy = vi.spyOn(
      GoogleContentSafetyClient.prototype,
      'classify',
    );

    await expect(
      getGoogleContentSafetyScores(fetchHTTP, tracer, ScalarTypes['IMAGE'], {
        apiKey: 'test-api-key',
        mediaUrl,
      }),
    ).rejects.toThrow(
      'Failed to fetch image for Google Content Safety API: Error: Failed to fetch image: 500 text/html',
    );
    expect(fetchHTTPMock).toHaveBeenCalledTimes(1);
    expect(classifySpy).not.toHaveBeenCalled();
  });

  it('should throw when the classification returns no priorities', async () => {
    const mediaBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const fetchHTTPMock = vi.fn<FetchHTTP>().mockResolvedValueOnce({
      status: 200,
      ok: true,
      headers: new Headers(),
      body: mediaBytes.buffer,
    });
    const fetchHTTP: FetchHTTP = async <T extends HandleResponseBody>(
      query: CoopRequestQuery<T>,
    ): Promise<CoopResponse<T>> =>
      fetchHTTPMock(query) as Promise<CoopResponse<T>>;
    const tracer = {
      getActiveSpan: () => undefined,
    } as unknown as SafeTracer;
    vi.spyOn(
      GoogleContentSafetyClient.prototype,
      'classify',
    ).mockResolvedValueOnce([]);

    await expect(
      getGoogleContentSafetyScores(fetchHTTP, tracer, ScalarTypes['IMAGE'], {
        apiKey: 'test-api-key',
        mediaUrl: 'https://example.com/image.png',
      }),
    ).rejects.toThrow('Empty Google Content Safety API results');
  });

  it('should throw a permanent error when the media exceeds the max size', async () => {
    const fetchHTTP: FetchHTTP = async () => {
      class ResponseExceededMaxSizeError extends Error {
        override name = 'ResponseExceededMaxSizeError';
      }
      throw new ResponseExceededMaxSizeError('body too large');
    };
    const tracer = {
      getActiveSpan: () => undefined,
    } as unknown as SafeTracer;
    const classifySpy = vi.spyOn(
      GoogleContentSafetyClient.prototype,
      'classify',
    );

    await expect(
      getGoogleContentSafetyScores(fetchHTTP, tracer, ScalarTypes['IMAGE'], {
        apiKey: 'test-api-key',
        mediaUrl: 'https://example.com/image.png',
      }),
    ).rejects.toThrow('Response too large');
    expect(classifySpy).not.toHaveBeenCalled();
  });
});

/* Component tests/narrow integration tests for the GoogleContentSafety lib file. */
describe('GoogleContentSafety lib file', () => {
  it('should download media and then request classification', async () => {
    const mediaUrl = 'https://example.com/image.png';
    const mediaBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const apiKey = 'test-api-key';
    const fetchHTTPMock = vi
      .fn<FetchHTTP>()
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        headers: new Headers(),
        body: mediaBytes.buffer,
      })
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        headers: new Headers(),
        body: { reviewPriorities: ['HIGH'], model_version: 'test-model' },
      });
    const fetchHTTP: FetchHTTP = async <T extends HandleResponseBody>(
      query: CoopRequestQuery<T>,
    ): Promise<CoopResponse<T>> =>
      fetchHTTPMock(query) as Promise<CoopResponse<T>>;
    const tracer = {
      getActiveSpan: () => undefined,
    } as unknown as SafeTracer;
    const getCredentials = vi.fn().mockResolvedValue({ apiKey });
    const input = {
      value: { type: ScalarTypes['IMAGE'], value: { url: mediaUrl } },
      matchingValues: undefined,
      actionPenalties: undefined,
      orgId: 'org1',
    };

    const result = await runGoogleContentSafetyImpl(
      getCredentials,
      input,
      async (req) =>
        getGoogleContentSafetyScores(
          fetchHTTP,
          tracer,
          ScalarTypes['IMAGE'],
          req,
        ),
    );

    expect(getCredentials).toHaveBeenCalledWith('org1');
    expect(result).toEqual({
      score: 'HIGH',
      outputType: {
        scalarType: ScalarTypes.STRING,
        enum: GOOGLE_CONTENT_SAFETY_PRIORITIES,
        ordered: true,
      },
    });
    expect(fetchHTTPMock).toHaveBeenCalledTimes(2);
    expect(fetchHTTPMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ url: mediaUrl, method: 'get' }),
    );
    expect(fetchHTTPMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        url: `https://contentsafety.googleapis.com/v1beta1/images:classify?key=${apiKey}`,
        method: 'post',
        body: jsonStringify({
          images: [Buffer.from(mediaBytes).toString('base64')],
        }),
      }),
    );
  });
});
