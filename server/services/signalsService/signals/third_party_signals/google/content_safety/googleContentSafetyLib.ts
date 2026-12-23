import { ScalarTypes } from '@roostorg/coop-types';
import { type ReadonlyDeep } from 'type-fest';

import { jsonStringify } from '../../../../../../utils/encoding.js';
import { makeSignalPermanentError } from '../../../../../../utils/errors.js';
import { getOwn, safeGet } from '../../../../../../utils/misc.js';
import type SafeTracer from '../../../../../../utils/SafeTracer.js';
import { type Bind3 } from '../../../../../../utils/typescript-types.js';
import { type FetchHTTP } from '../../../../../networkingService/index.js';
import { type GetCredentials } from '../../../../../signalAuthService/signalAuthService.js';
import { type SignalInput } from '../../../SignalBase.js';
import { fetchMedia, fetchWithTimeout } from './fetchUtils.js';

export const GOOGLE_CONTENT_SAFETY_PRIORITIES = [
  'VERY_LOW',
  'LOW',
  'MEDIUM',
  'HIGH',
  'VERY_HIGH',
] as const;

export type GoogleContentSafetyPriority =
  (typeof GOOGLE_CONTENT_SAFETY_PRIORITIES)[number];

type GoogleContentSafetyMediaType = ScalarTypes['IMAGE'] | ScalarTypes['VIDEO'];

const MEDIA_SETTINGS = {
  IMAGE: {
    baseUrl: 'https://contentsafety.googleapis.com/v1beta1/images:classify',
    requestBodyKey: 'images',
    downloadTimeoutMs: 10_000,
    uiName: 'image',
  },
  VIDEO: {
    baseUrl: 'https://contentsafety.googleapis.com/v1beta1/videos:classify',
    requestBodyKey: 'videos',
    downloadTimeoutMs: 60_000,
    uiName: 'video',
  },
} as const satisfies Record<
  GoogleContentSafetyMediaType,
  {
    baseUrl: string;
    requestBodyKey: string;
    downloadTimeoutMs: number;
    uiName: string;
  }
>;

export interface GoogleContentSafetyOptions {
  apiKey: string;
  /** Timeout for requests to the API in milliseconds. */
  timeoutMs?: number;
  fetchHTTP: FetchHTTP;
  googleContentSafetyMediaType: GoogleContentSafetyMediaType;
}

export interface ClassificationResult {
  reviewPriorities: GoogleContentSafetyPriority[];
  modelVersion?: string;
}

export class GoogleContentSafetyClient {
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchHTTP: FetchHTTP;
  private readonly googleContentSafetyMediaType: GoogleContentSafetyMediaType;

  constructor(options: GoogleContentSafetyOptions) {
    if (!options.apiKey) {
      throw new Error('Google Content Safety API key is required.');
    }
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.fetchHTTP = options.fetchHTTP;
    this.googleContentSafetyMediaType = options.googleContentSafetyMediaType;
  }

  /**
   * Uses the Google Content Safety API to classify a list of images or video files.
   *
   */
  public async classify(
    materials: (Buffer | Uint8Array)[],
  ): Promise<ReadonlyDeep<GoogleContentSafetyPriority[]>> {
    const mediaSettings = getOwn(
      MEDIA_SETTINGS,
      this.googleContentSafetyMediaType,
    )!;
    const url = `${mediaSettings.baseUrl}?key=${this.apiKey}`;

    const reqBody = {
      [mediaSettings.requestBodyKey]: materials.map((material) => {
        if (Buffer.isBuffer(material)) {
          return material.toString('base64');
        }
        return Buffer.from(material).toString('base64');
      }),
    };

    try {
      const response = await fetchWithTimeout(
        this.fetchHTTP,
        url,
        {
          method: 'post',
          headers: { 'Content-Type': 'application/json' },
          body: jsonStringify(reqBody),
        },
        this.timeoutMs,
      );

      if (!response.ok) {
        throw new Error(
          `Google Content Safety API request failed with status ${response.status}`,
        );
      }

      const responseJson = (response.body ?? undefined) as
        | {
            reviewPriorities: GoogleContentSafetyPriority[];
            model_version: string;
          }
        | undefined;

      if (!responseJson?.reviewPriorities) {
        throw new Error('Google Content Safety API returned unexpected format');
      }

      return responseJson.reviewPriorities;
    } catch (error: unknown) {
      // Map known errors or rethrow
      if (error instanceof Error) {
        throw new Error(`Google Content Safety API Error: ${error.message}`);
      }
      throw error;
    }
  }
}

export async function runGoogleContentSafetyImpl(
  getGoogleContentSafetyCredentials: GetCredentials<'GOOGLE_CONTENT_SAFETY_API'>,
  input: SignalInput<ScalarTypes['IMAGE']> | SignalInput<ScalarTypes['VIDEO']>,
  getGoogleContentSafetyScores: FetchGoogleContentSafetyScores,
) {
  const { value, orgId } = input;
  const credential = await getGoogleContentSafetyCredentials(orgId);

  if (!credential?.apiKey) {
    throw new Error('Missing API credentials');
  }

  const response = await getGoogleContentSafetyScores({
    mediaUrl: value.value.url,
    apiKey: credential.apiKey,
  });

  if (response.length === 0) {
    throw new Error('Empty Google Content Safety API results');
  }

  const priority = response[0];

  return {
    score: priority,
    outputType: {
      scalarType: ScalarTypes.STRING,
      enum: GOOGLE_CONTENT_SAFETY_PRIORITIES,
      ordered: true as const,
    },
  };
}

export type FetchGoogleContentSafetyScores = Bind3<
  typeof getGoogleContentSafetyScores,
  FetchHTTP,
  SafeTracer,
  ScalarTypes['IMAGE']
>;

const CONTENT_SAFETY_API_TIMEOUT_MS = 10_000;

export async function getGoogleContentSafetyScores(
  fetchHTTP: FetchHTTP,
  tracer: SafeTracer,
  googleContentSafetyMediaType: GoogleContentSafetyMediaType,
  req: { apiKey: string; mediaUrl: string },
): Promise<ReadonlyDeep<GoogleContentSafetyPriority[]>> {
  const { apiKey, mediaUrl } = req;
  const mediaSettings = getOwn(MEDIA_SETTINGS, googleContentSafetyMediaType)!;

  let mediaBuffer: Buffer;
  try {
    mediaBuffer = await fetchMedia(
      fetchHTTP,
      mediaUrl,
      mediaSettings.downloadTimeoutMs,
    );
  } catch (e) {
    if (safeGet(e, ['name']) === 'ResponseExceededMaxSizeError') {
      throw makeSignalPermanentError('Response too large', {
        shouldErrorSpan: true,
      });
    }
    const activeSpan = tracer.getActiveSpan();
    if (activeSpan?.isRecording()) {
      activeSpan.recordException(e as Error);
    }
    throw new Error(
      `Failed to fetch ${mediaSettings.uiName} for Google Content Safety API: ${String(e)}`,
    );
  }

  try {
    const client = new GoogleContentSafetyClient({
      apiKey,
      fetchHTTP,
      timeoutMs: CONTENT_SAFETY_API_TIMEOUT_MS,
      googleContentSafetyMediaType,
    });
    // Signals run one media item at a time, so each request will have a single item.
    // If we decide to batch in the future, we would send multiple items here.
    const priority = (await client.classify([mediaBuffer]))[0];

    if (priority === undefined) {
      throw new Error('Empty Google Content Safety API results');
    }
    return [priority];
  } catch (e) {
    if (safeGet(e, ['name']) === 'ResponseExceededMaxSizeError') {
      throw makeSignalPermanentError('Response too large', {
        shouldErrorSpan: true,
      });
    }
    const activeSpan = tracer.getActiveSpan();
    if (activeSpan?.isRecording()) {
      activeSpan.recordException(e as Error);
    }
    throw e;
  }
}
