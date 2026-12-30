import { trace } from '@opentelemetry/api';
import { ScalarTypes } from '@roostorg/coop-types';
import { Headers } from 'undici';
import { vi } from 'vitest';

import { jsonStringify } from '../../../../../../utils/encoding.js';
import SafeTracer from '../../../../../../utils/SafeTracer.js';
import {
  type CoopRequestQuery,
  type CoopResponse,
  type FetchHTTP,
  type HandleResponseBody,
} from '../../../../../networkingService/index.js';
import { type GetCredentials } from '../../../../../signalAuthService/signalAuthService.js';
import { Integration } from '../../../../types/Integration.js';
import { SignalPricingStructure } from '../../../../types/SignalPricingStructure.js';
import { SignalType } from '../../../../types/SignalType.js';
import {
  getGoogleContentSafetyScores,
  GOOGLE_CONTENT_SAFETY_PRIORITIES,
} from './googleContentSafetyLib.js';
import GoogleContentSafetyVideoSignal from './GoogleContentSafetyVideoSignal.js';

/**
 * Narrow unit tests for the GoogleContentSafetyVideoSignal class functions.
 */
describe('GoogleContentSafetyVideoSignal class', () => {
  it('correctly initializes', () => {
    const getCredentials = vi.fn<GetCredentials<'GOOGLE_CONTENT_SAFETY_API'>>();
    const signal = new GoogleContentSafetyVideoSignal(getCredentials, vi.fn());
    expect(signal).toBeInstanceOf(GoogleContentSafetyVideoSignal);
  });
  it('returns the correct information from getters', () => {
    const getCredentials = vi.fn<GetCredentials<'GOOGLE_CONTENT_SAFETY_API'>>();
    const signal = new GoogleContentSafetyVideoSignal(getCredentials, vi.fn());
    expect(signal.id).toEqual({
      type: SignalType.GOOGLE_CONTENT_SAFETY_API_VIDEO,
    });
    expect(signal.displayName).toBe('Google Content Safety API - Video');
    expect(signal.description).toBe(
      `Google's Content Safety API uses AI to classify and prioritize files for child safety manual review. The API returns a priority value (VERY_LOW, LOW, MEDIUM, HIGH, VERY_HIGH) indicating the likelihood that the video is abusive.`,
    );
    expect(signal.docsUrl).toBe(
      'https://protectingchildren.google/tools-for-partners/',
    );
    expect(signal.integration).toBe(Integration.GOOGLE_CONTENT_SAFETY_API);
    expect(signal.pricingStructure).toBe(SignalPricingStructure.FREE);
    expect(signal.recommendedThresholds).toEqual({
      highPrecisionThreshold: 'VERY_HIGH',
      highRecallThreshold: 'MEDIUM',
    });
    expect(signal.supportedLanguages).toBe('ALL');
    expect(signal.eligibleSubcategories).toEqual([]);
    expect(signal.needsActionPenalties).toBe(false);
    expect(signal.needsMatchingValues).toBe(false);
    expect(signal.eligibleInputs).toEqual([ScalarTypes.VIDEO]);
    expect(signal.outputType).toEqual({
      scalarType: ScalarTypes.STRING,
      enum: GOOGLE_CONTENT_SAFETY_PRIORITIES,
      ordered: true,
    });
    expect(signal.allowedInAutomatedRules).toBe(false);
  });
  it('returns the correct cost', () => {
    const getCredentials = vi.fn<GetCredentials<'GOOGLE_CONTENT_SAFETY_API'>>();
    const signal = new GoogleContentSafetyVideoSignal(getCredentials, vi.fn());
    expect(signal.getCost()).toBe(0);
  });
});

/* Component tests/narrow integration tests for the GoogleContentSafetyVideoSignal class. */
describe('GoogleContentSafetyVideoSignal component', () => {
  it('passes downloaded video bytes to Google and returns its priority', async () => {
    // These are fixtures only; neither a video server nor Google's API is contacted.
    const orgId = 'org-1';
    const apiKey = 'test-api-key';
    const videoUrl = 'https://example.test/video.mp4';
    const videoBytes = Buffer.from([0x00, 0x01, 0xfe, 0xff]);
    const videoArrayBuffer = Uint8Array.from(videoBytes).buffer;

    // Both HTTP responses are mocked: video download, then Google classification.
    const fetchHTTPMock = vi
      .fn<FetchHTTP>()
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        headers: new Headers(),
        body: videoArrayBuffer,
      })
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        headers: new Headers(),
        body: {
          reviewPriorities: ['HIGH'],
          model_version: 'test-model',
        },
      });
    const fetchHTTP: FetchHTTP = async <T extends HandleResponseBody>(
      query: CoopRequestQuery<T>,
    ): Promise<CoopResponse<T>> =>
      // Vitest widens the generic return type of the mock; the queued response
      // matches each request's handleResponseBody mode.
      fetchHTTPMock(query) as Promise<CoopResponse<T>>;

    // Credentials are stubbed; the Coop components are used.
    const getCredentials = vi.fn<GetCredentials<'GOOGLE_CONTENT_SAFETY_API'>>();
    getCredentials.mockResolvedValue({ apiKey });

    const signal = new GoogleContentSafetyVideoSignal(
      getCredentials,
      getGoogleContentSafetyScores.bind(
        null,
        fetchHTTP,
        new SafeTracer(trace.getTracer('noop')),
        ScalarTypes['VIDEO'],
      ),
    );

    // Run the signal with a tagged video input.
    const result = await signal.run({
      orgId,
      value: { type: ScalarTypes.VIDEO, value: { url: videoUrl } },
      matchingValues: undefined,
      actionPenalties: undefined,
    });

    // Verify the component looks up credentials and performs the GET-then-POST flow.
    expect(getCredentials).toHaveBeenCalledWith(orgId);
    expect(fetchHTTPMock).toHaveBeenCalledTimes(2);
    expect(fetchHTTPMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        url: videoUrl,
        method: 'get',
        isUntrustedUrl: true,
        timeoutMs: 60_000,
        handleResponseBody: 'as-array-buffer',
      }),
    );
    expect(fetchHTTPMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        url: `https://contentsafety.googleapis.com/v1beta1/videos:classify?key=${apiKey}`,
        method: 'post',
        isUntrustedUrl: false,
        handleResponseBody: 'as-json',
        body: jsonStringify({ videos: [videoBytes.toString('base64')] }),
      }),
    );

    // Verify the real signal maps Google's priority into its output shape.
    expect(result).toEqual({
      score: 'HIGH',
      outputType: {
        scalarType: ScalarTypes.STRING,
        enum: GOOGLE_CONTENT_SAFETY_PRIORITIES,
        ordered: true,
      },
    });
  });

  it('does not call Google when downloading the video fails', async () => {
    const orgId = 'org-1';
    const apiKey = 'test-api-key';
    const videoUrl = 'https://example.test/video.mp4';
    // Mock the video host returning 404; the real pipeline should stop here.
    const fetchHTTPMock = vi.fn<FetchHTTP>().mockResolvedValueOnce({
      status: 404,
      ok: false,
      headers: new Headers(),
      body: undefined,
    });
    const fetchHTTP: FetchHTTP = async <T extends HandleResponseBody>(
      query: CoopRequestQuery<T>,
    ): Promise<CoopResponse<T>> =>
      fetchHTTPMock(query) as Promise<CoopResponse<T>>;
    const getCredentials = vi.fn<GetCredentials<'GOOGLE_CONTENT_SAFETY_API'>>();
    getCredentials.mockResolvedValue({ apiKey });
    const signal = new GoogleContentSafetyVideoSignal(
      getCredentials,
      getGoogleContentSafetyScores.bind(
        null,
        fetchHTTP,
        new SafeTracer(trace.getTracer('noop')),
        ScalarTypes['VIDEO'],
      ),
    );

    await expect(
      signal.run({
        orgId,
        value: { type: ScalarTypes.VIDEO, value: { url: videoUrl } },
        matchingValues: undefined,
        actionPenalties: undefined,
      }),
    ).rejects.toThrow('Failed to fetch video for Google Content Safety API');

    // The failed download propagates, and no Google POST is attempted.
    expect(fetchHTTPMock).toHaveBeenCalledTimes(1);
    expect(fetchHTTPMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        url: videoUrl,
        method: 'get',
        isUntrustedUrl: true,
        handleResponseBody: 'as-array-buffer',
      }),
    );
  });

  it('surfaces a Google API error after downloading the video', async () => {
    const orgId = 'org-1';
    const apiKey = 'test-api-key';
    const videoUrl = 'https://example.test/video.mp4';
    const videoArrayBuffer = Uint8Array.from([0x00, 0x01]).buffer;
    // Mock a successful video GET followed by an unavailable Google API POST.
    const fetchHTTPMock = vi
      .fn<FetchHTTP>()
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        headers: new Headers(),
        body: videoArrayBuffer,
      })
      .mockResolvedValueOnce({
        status: 503,
        ok: false,
        headers: new Headers(),
        body: { error: 'unavailable' },
      });
    const fetchHTTP: FetchHTTP = async <T extends HandleResponseBody>(
      query: CoopRequestQuery<T>,
    ): Promise<CoopResponse<T>> =>
      fetchHTTPMock(query) as Promise<CoopResponse<T>>;
    const getCredentials = vi.fn<GetCredentials<'GOOGLE_CONTENT_SAFETY_API'>>();
    getCredentials.mockResolvedValue({ apiKey });
    const signal = new GoogleContentSafetyVideoSignal(
      getCredentials,
      getGoogleContentSafetyScores.bind(
        null,
        fetchHTTP,
        new SafeTracer(trace.getTracer('noop')),
        ScalarTypes['VIDEO'],
      ),
    );

    await expect(
      signal.run({
        orgId,
        value: { type: ScalarTypes.VIDEO, value: { url: videoUrl } },
        matchingValues: undefined,
        actionPenalties: undefined,
      }),
    ).rejects.toThrow(
      'Google Content Safety API Error: Google Content Safety API request failed with status 503',
    );

    // The API error propagates after both requests are made, in order.
    expect(fetchHTTPMock).toHaveBeenCalledTimes(2);
    expect(fetchHTTPMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        url: videoUrl,
        method: 'get',
      }),
    );
    expect(fetchHTTPMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        url: `https://contentsafety.googleapis.com/v1beta1/videos:classify?key=${apiKey}`,
        method: 'post',
        body: jsonStringify({
          videos: [Buffer.from(videoArrayBuffer).toString('base64')],
        }),
      }),
    );
  });
});
