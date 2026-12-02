/**
 * Semantic video matching with HMA's CLIP image: key frames, per-frame
 * lookups, and ranking of the banked videos and images they match. See
 * docs/integrations/hma-clip.md.
 */

import pLimit from 'p-limit';
import { FormData } from 'undici';

import type { Dependencies } from '../../iocContainer/index.js';
import { getOwn } from '../../utils/misc.js';
import { CLIP_MAX_DISTANCE, isClipEmbedding, parseDistance } from './clip.js';
import type { LookupResponse } from './index.js';

/** A key frame of a query video, as /v/frames returns it. */
export interface VideoFrame {
  index: number;
  seconds: number;
  clipFloat: string;
}

/** A video's key frames, and whether every candidate frame was junk. */
export interface VideoFrames {
  frames: VideoFrame[];
  noUsableFrames: boolean;
}

/** One bank item that one query frame matched. */
export interface FrameMatch {
  /** Position of the query frame in the list of query frames. */
  queryFrame: number;
  /** Where the query frame is in the query video. */
  querySeconds: number;
  bank: string;
  bankContentId: number;
  distance: number;
}

/** What a matched bank item belongs to. */
export type MatchedItem =
  | { type: 'video'; contentId: string }
  | { type: 'image'; bankContentId: number };

/** A bank item: what it belongs to and, for a video frame, where it is. */
export interface BankItem {
  item: MatchedItem;
  /** Position of the frame in the banked video; absent for an image. */
  seconds?: number;
}

/** A query frame that matched an item, at its closest match. */
export interface MatchedFrame {
  querySeconds: number;
  /** Where in the banked video it matched; absent for an image. */
  bankedSeconds?: number;
  distance: number;
}

export interface VideoMatch {
  bank: string;
  item: MatchedItem;
  score: number;
  /** One entry per query frame that matched this item, in query video order. */
  frames: MatchedFrame[];
  closestDistance: number;
}

/** Reads a bank item's metadata: a frame of a banked video, or an image. */
export function bankItemFromMetadata(
  bankContentId: number,
  metadata: unknown,
): BankItem {
  if (typeof metadata === 'object' && metadata !== null) {
    const { content_id: contentId, json } = metadata as {
      content_id?: unknown;
      json?: unknown;
    };
    const frame =
      typeof json === 'object' && json !== null
        ? (json as { frame_index?: unknown; seconds?: unknown })
        : undefined;
    if (
      typeof frame?.frame_index === 'number' &&
      typeof contentId === 'string' &&
      contentId !== ''
    ) {
      return {
        item: { type: 'video', contentId },
        ...(typeof frame.seconds === 'number' && Number.isFinite(frame.seconds)
          ? { seconds: frame.seconds }
          : {}),
      };
    }
  }
  return { item: { type: 'image', bankContentId } };
}

// Float sums can differ in the last bit, so closer scores count as a tie.
const SCORE_TOLERANCE = 1e-9;

function itemKey(bank: string, item: MatchedItem) {
  return item.type === 'video'
    ? `${bank}\u0000video\u0000${item.contentId}`
    : `${bank}\u0000image\u0000${item.bankContentId}`;
}

/**
 * Groups frame matches by banked video (or image), counting each query frame
 * once at its closest match. Score: sum of (1 - distance / maxDistance).
 * Ranked by score, then closest frame, then name.
 */
export function rankVideoMatches(
  matches: readonly FrameMatch[],
  bankItemOf: (bank: string, bankContentId: number) => BankItem,
  maxDistance: number,
): VideoMatch[] {
  const groups = new Map<
    string,
    {
      bank: string;
      item: MatchedItem;
      closestByFrame: Map<number, MatchedFrame>;
    }
  >();
  for (const match of matches) {
    if (!(match.distance <= maxDistance)) {
      continue;
    }
    const { item, seconds } = bankItemOf(match.bank, match.bankContentId);
    const key = itemKey(match.bank, item);
    let group = groups.get(key);
    if (group === undefined) {
      group = { bank: match.bank, item, closestByFrame: new Map() };
      groups.set(key, group);
    }
    const previous = group.closestByFrame.get(match.queryFrame);
    if (previous === undefined || match.distance < previous.distance) {
      group.closestByFrame.set(match.queryFrame, {
        querySeconds: match.querySeconds,
        ...(seconds !== undefined ? { bankedSeconds: seconds } : {}),
        distance: match.distance,
      });
    }
  }

  return [...groups.entries()]
    .map(([key, { bank, item, closestByFrame }]) => {
      const frames = [...closestByFrame.values()].sort(
        (a, b) => a.querySeconds - b.querySeconds,
      );
      return {
        key,
        match: {
          bank,
          item,
          score: frames.reduce(
            (sum, frame) => sum + (1 - frame.distance / maxDistance),
            0,
          ),
          frames,
          closestDistance: Math.min(...frames.map((f) => f.distance)),
        },
      };
    })
    .sort((a, b) => {
      const byScore = b.match.score - a.match.score;
      if (Math.abs(byScore) > SCORE_TOLERANCE) {
        return byScore;
      }
      return (
        a.match.closestDistance - b.match.closestDistance ||
        (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
      );
    })
    .map(({ match }) => match);
}

/** The HMA service's client, passed in by HmaService. */
export interface HmaVideoClient {
  fetchHTTP: Dependencies['fetchHTTP'];
  hmaServiceUrl: string;
  lookupContent: (options: {
    signal: string;
    signalType: string;
    hmaBankIds: string[];
  }) => Promise<LookupResponse>;
}

// Frame selection can take minutes for a long video; see HMA_VIDEO_TIMEOUT_MS.
const DEFAULT_VIDEO_TIMEOUT_MS = 5 * 60_000;

// Requests in flight at once per video, so long videos do not flood HMA.
const VIDEO_LOOKUP_CONCURRENCY = 8;

function videoTimeoutMs(): number {
  const raw = process.env.HMA_VIDEO_TIMEOUT_MS;
  if (raw === undefined || raw.trim() === '') {
    return DEFAULT_VIDEO_TIMEOUT_MS;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(
      'HMA_VIDEO_TIMEOUT_MS must be a positive whole number of milliseconds',
    );
  }
  return value;
}

/** Validates the /v/frames answer, whose embeddings are later sent to HMA. */
function parseVideoFrames(body: unknown): VideoFrames {
  const { frames, report } = (body ?? {}) as {
    frames?: unknown;
    report?: { no_usable_frames?: unknown };
  };
  if (!Array.isArray(frames)) {
    throw new Error('HMA returned no frame list for the video');
  }
  return {
    frames: frames.map((frame: unknown) => {
      const {
        index,
        seconds,
        clip_float: clipFloat,
      } = (frame ?? {}) as {
        index?: unknown;
        seconds?: unknown;
        clip_float?: unknown;
      };
      if (
        !Number.isInteger(index) ||
        typeof seconds !== 'number' ||
        !isClipEmbedding(clipFloat)
      ) {
        throw new Error('HMA returned a malformed video frame');
      }
      return { index: index as number, seconds, clipFloat };
    }),
    noUsableFrames: report?.no_usable_frames === true,
  };
}

/** HMA refused the video itself (400, 413, 422), so retrying cannot help. */
export class VideoRejectedError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'VideoRejectedError';
  }
}

const REJECTED_STATUSES = [400, 413, 422];

function throwIfRejected(response: { status: number; body?: unknown }) {
  if (REJECTED_STATUSES.includes(response.status)) {
    const { message } = (response.body ?? {}) as { message?: unknown };
    throw new VideoRejectedError(
      response.status,
      typeof message === 'string' ? message : 'HMA could not use the video',
    );
  }
}

/** The key frames of the video at `url`, with their CLIP embeddings. */
export async function selectVideoFrames(
  hma: HmaVideoClient,
  url: string,
): Promise<VideoFrames> {
  const response = await hma.fetchHTTP({
    url: `${hma.hmaServiceUrl}/v/frames?url=${encodeURIComponent(url)}`,
    isUntrustedUrl: false,
    method: 'get',
    handleResponseBody: 'as-json',
    timeoutMs: videoTimeoutMs(),
  });
  throwIfRejected(response);
  if (!response.ok) {
    throw new Error(`Failed to select video frames: ${response.status}`);
  }
  return parseVideoFrames(response.body);
}

/** The banked videos and images in `hmaBankIds` that `frames` match, best first. */
export async function findVideoMatches(
  hma: HmaVideoClient,
  hmaBankIds: string[],
  frames: readonly VideoFrame[],
): Promise<VideoMatch[]> {
  if (hmaBankIds.length === 0 || frames.length === 0) {
    return [];
  }
  const limit = pLimit(VIDEO_LOOKUP_CONCURRENCY);

  const lookups = await Promise.all(
    frames.map(async (frame) =>
      limit(async () => ({
        querySeconds: frame.seconds,
        lookup: await hma.lookupContent({
          signal: frame.clipFloat,
          signalType: 'clip_float',
          hmaBankIds,
        }),
      })),
    ),
  );
  const matches: FrameMatch[] = lookups.flatMap(
    ({ querySeconds, lookup }, queryFrame) =>
      hmaBankIds.flatMap((bank) => {
        const bankMatches = getOwn(lookup, bank);
        return (Array.isArray(bankMatches) ? bankMatches : []).flatMap(
          (match) => {
            const distance = parseDistance(match.distance);
            return distance !== undefined &&
              distance <= CLIP_MAX_DISTANCE &&
              Number.isInteger(match.bank_content_id)
              ? [
                  {
                    queryFrame,
                    querySeconds,
                    bank,
                    bankContentId: match.bank_content_id,
                    distance,
                  },
                ]
              : [];
          },
        );
      }),
  );

  // Read what each matched item belongs to once, however many frames hit it.
  const itemKey = (bank: string, id: number) => `${bank}/${id}`;
  const distinct = new Map<string, FrameMatch>(
    matches.map((m) => [itemKey(m.bank, m.bankContentId), m]),
  );
  const items = new Map<string, BankItem>();
  await Promise.all(
    [...distinct].map(async ([key, { bank, bankContentId }]) =>
      limit(async () => {
        const content = await getBankContent(hma, bank, bankContentId);
        if (content !== undefined) {
          items.set(key, bankItemFromMetadata(bankContentId, content.metadata));
        }
      }),
    ),
  );

  return rankVideoMatches(
    matches.filter((m) => items.has(itemKey(m.bank, m.bankContentId))),
    (bank, id) => items.get(itemKey(bank, id))!,
    CLIP_MAX_DISTANCE,
  );
}

/** A bank item with its metadata, or undefined if it was deleted. */
async function getBankContent(
  hma: HmaVideoClient,
  bankName: string,
  bankContentId: number,
): Promise<{ metadata?: unknown } | undefined> {
  const response = await hma.fetchHTTP({
    url: `${hma.hmaServiceUrl}/c/bank/${encodeURIComponent(bankName)}/content/${bankContentId}`,
    isUntrustedUrl: false,
    method: 'get',
    handleResponseBody: 'as-json',
  });
  if (response.status === 404) {
    return undefined;
  }
  if (!response.ok) {
    throw new Error(`Failed to read bank content: ${response.status}`);
  }
  return response.body as { metadata?: unknown };
}

/** A video added to a bank: the SHA-256 it is banked under, and its frames. */
export interface BankedVideo {
  contentId: string;
  /** One bank item per kept frame, in video order. */
  items: { id: number; index: number; seconds: number }[];
}

/** Adds a video's key frames to a bank, one item per frame (all or none). */
export async function addVideoToBank(
  hma: HmaVideoClient,
  hmaBankName: string,
  video: Blob,
  fileName?: string,
): Promise<BankedVideo> {
  const formData = new FormData();
  formData.append('video', video, fileName ?? 'video');
  const query = fileName
    ? `?${new URLSearchParams({ file_name: fileName }).toString()}`
    : '';
  const response = await hma.fetchHTTP({
    url: `${hma.hmaServiceUrl}/v/bank/${encodeURIComponent(hmaBankName)}${query}`,
    isUntrustedUrl: false,
    method: 'post',
    // undici adds the multipart boundary itself when serializing the FormData.
    body: formData,
    handleResponseBody: 'as-json',
    timeoutMs: videoTimeoutMs(),
  });
  throwIfRejected(response);
  if (!response.ok) {
    throw new Error(`Failed to add the video to the bank: ${response.status}`);
  }
  const { content_id: contentId, items } = (response.body ?? {}) as {
    content_id?: unknown;
    items?: unknown;
  };
  if (typeof contentId !== 'string' || !Array.isArray(items)) {
    throw new Error('HMA returned a malformed answer for the banked video');
  }
  return { contentId, items: items as BankedVideo['items'] };
}
