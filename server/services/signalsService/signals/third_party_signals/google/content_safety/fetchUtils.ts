import type {
  CoopResponse,
  FetchHTTP,
} from '../../../../../networkingService/index.js';

export async function fetchWithTimeout(
  fetchHTTP: FetchHTTP,
  url: string,
  options: {
    method: 'post';
    headers: Record<string, string>;
    body: string;
  },
  timeoutMs: number,
): Promise<CoopResponse<'as-json'>> {
  return fetchHTTP({
    url,
    isUntrustedUrl: false,
    method: 'post',
    headers: options.headers,
    body: options.body,
    timeoutMs,
    handleResponseBody: 'as-json',
  });
}

export async function fetchImage(
  fetchHTTP: FetchHTTP,
  url: string,
  timeoutMs: number,
): Promise<Buffer> {
  const response = await fetchHTTP({
    url,
    isUntrustedUrl: true,
    method: 'get',
    timeoutMs,
    handleResponseBody: 'as-array-buffer',
    // Google accepts a 10MB JSON body. Base64 expands media by about a third,
    // so files Google can take are under 25MB. The default 5MB cap rejects them.
    maxResponseSize: '25mb',
  });

  if (!response.ok || response.body === undefined) {
    throw new Error(
      `Failed to fetch image: ${response.status} ${response.headers.get('content-type') ?? 'unknown'}`,
    );
  }

  return Buffer.from(response.body);
}
