/**
 * Semantic video matching with HMA's CLIP image: key frames, per-frame
 * lookups, and ranking of the banked videos and images they match. See
 * docs/integrations/hma-clip.md.
 */

import pLimit, { type LimitFunction } from 'p-limit';
import { FormData } from 'undici';

import type { Dependencies } from '../../iocContainer/index.js';
import { safeGetEnvInt } from '../../iocContainer/utils.js';
import { cached } from '../../utils/caching.js';
import { getOwn } from '../../utils/misc.js';
import { CLIP_MAX_DISTANCE, isClipEmbedding, parseDistance } from './clip.js';
import { HmaRequestError } from './errors.js';
import type { LookupResponse } from './index.js';

/** A key frame of a query video, as /v/frames returns it. */
export interface VideoFrame {
  index: number;
  seconds: number;
  clipFloat: string;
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

/** What a matched bank item belongs to, with the file name it was banked under if any. */
type MatchedItem =
  | { type: 'video'; contentId: string; fileName?: string }
  | { type: 'image'; bankContentId: number; fileName?: string };

/** A bank item: what it belongs to and, for a video frame, where it is. */
export interface BankItem {
  item: MatchedItem;
  /** Position of the frame in the banked video; absent for an image. */
  seconds?: number;
}

/** A query frame that matched an item, at its closest match. */
interface MatchedFrame {
  querySeconds: number;
  /** The bank item (the banked frame or image) it matched. */
  bankContentId: number;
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
        ? (json as {
            frame_index?: unknown;
            seconds?: unknown;
            file_name?: unknown;
          })
        : undefined;
    const fileName =
      typeof frame?.file_name === 'string' && frame.file_name !== ''
        ? { fileName: frame.file_name }
        : {};
    if (
      typeof frame?.frame_index === 'number' &&
      typeof contentId === 'string' &&
      contentId !== ''
    ) {
      return {
        item: { type: 'video', contentId, ...fileName },
        ...(typeof frame.seconds === 'number' && Number.isFinite(frame.seconds)
          ? { seconds: frame.seconds }
          : {}),
      };
    }
    return { item: { type: 'image', bankContentId, ...fileName } };
  }
  return { item: { type: 'image', bankContentId } };
}

// Float sums can differ in the last bit, so closer scores count as a tie.
const SCORE_TOLERANCE = 1e-9;
// The image signal's scale; a banked image or a long match cannot score more.
const MAX_SCORE = 1;

function itemKey(bank: string, item: MatchedItem) {
  return item.type === 'video'
    ? `${bank}\u0000video\u0000${item.contentId}`
    : `${bank}\u0000image\u0000${item.bankContentId}`;
}

/**
 * Groups frame matches by banked video (or image), counting each query frame
 * once at its closest match. Score: sum of (1 - distance / 0.10), at most 1.
 * Ranked by score, then closest frame, then name. Matches of unknown items are skipped.
 */
export function rankVideoMatches(
  matches: readonly FrameMatch[],
  bankItemOf: (bank: string, bankContentId: number) => BankItem | undefined,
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
    const bankItem = bankItemOf(match.bank, match.bankContentId);
    if (bankItem === undefined) {
      continue;
    }
    const { item, seconds } = bankItem;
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
        bankContentId: match.bankContentId,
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
          score: Math.min(
            MAX_SCORE,
            frames.reduce(
              (sum, frame) => sum + (1 - frame.distance / CLIP_MAX_DISTANCE),
              0,
            ),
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

/** Where HMA is, and how to reach it. */
export interface HmaConnection {
  fetchHTTP: Dependencies['fetchHTTP'];
  hmaServiceUrl: string;
}

/** The HMA service's client, passed in by HmaService. */
export interface HmaVideoClient extends HmaConnection {
  lookupContent: (options: {
    signal: string;
    signalType: string;
    hmaBankIds: string[];
  }) => Promise<LookupResponse>;
  /** A bank item's place in its video (see readBankItem), possibly cached. */
  bankItem: (
    bankName: string,
    bankContentId: number,
  ) => Promise<BankItem | undefined>;
}

// Frame selection can take minutes for a long video. 30 s past HMA's own deadline
// (HMA_VIDEO_DEADLINE_SECONDS, 300), so HMA's final answer arrives before Coop gives up.
const videoTimeoutMs = () => safeGetEnvInt('HMA_VIDEO_TIMEOUT_MS', 330_000);

// Videos HMA works on at once for this Coop process, across all rules and items;
// the rest wait. Each one keeps HMA's CPU busy, so more at once mostly adds
// contention: on 12 CPUs, 4 was fastest (see docs/integrations/hma-clip-video.md).
let videoLimit: { size: number; run: LimitFunction } | undefined;
async function limitVideos<T>(work: () => Promise<T>): Promise<T> {
  const size = safeGetEnvInt('HMA_VIDEO_CONCURRENCY', 2);
  if (videoLimit?.size !== size) {
    videoLimit = { size, run: pLimit(size) };
  }
  return videoLimit.run(work);
}

// Reading one bank item's metadata is a database read in HMA.
const BANK_CONTENT_TIMEOUT_MS = 30_000;

// Requests in flight at once per video, so long videos do not flood HMA.
const VIDEO_LOOKUP_CONCURRENCY = 8;

/** Validates the /v/frames answer, whose embeddings are later sent to HMA. */
function parseVideoFrames(body: unknown): VideoFrame[] {
  const { frames } = (body ?? {}) as { frames?: unknown };
  if (!Array.isArray(frames)) {
    throw new Error('HMA returned no frame list for the video');
  }
  return frames.map((frame: unknown) => {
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
  });
}

/** Throws an HmaRequestError for a non-OK answer, with HMA's own message if it gave one. */
function throwUnlessOk(
  response: { ok: boolean; status: number; body?: unknown },
  fallbackMessage: string,
) {
  if (!response.ok) {
    const { message } = (response.body ?? {}) as { message?: unknown };
    throw new HmaRequestError(
      typeof message === 'string' ? message : fallbackMessage,
      response.status,
    );
  }
}

/** The key frames of the video at `url`, with their CLIP embeddings. */
export async function selectVideoFrames(
  hma: HmaVideoClient,
  url: string,
): Promise<VideoFrame[]> {
  // The timeout starts when HMA gets the video, not while it waits its turn.
  const response = await limitVideos(async () =>
    hma.fetchHTTP({
      url: `${hma.hmaServiceUrl}/v/frames?url=${encodeURIComponent(url)}`,
      isUntrustedUrl: false,
      method: 'get',
      handleResponseBody: 'as-json',
      timeoutMs: videoTimeoutMs(),
    }),
  );
  throwUnlessOk(response, 'Failed to select video frames');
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
  const contentKey = (bank: string, id: number) => `${bank}/${id}`;
  const distinct = new Map(
    matches.map((m) => [contentKey(m.bank, m.bankContentId), m] as const),
  );
  const items = new Map<string, BankItem>();
  await Promise.all(
    [...distinct].map(async ([key, { bank, bankContentId }]) =>
      limit(async () => {
        const item = await hma.bankItem(bank, bankContentId);
        if (item !== undefined) {
          items.set(key, item);
        }
      }),
    ),
  );

  return rankVideoMatches(matches, (bank, id) =>
    items.get(contentKey(bank, id)),
  );
}

/** A bank item's place in its video, or undefined if it was deleted. */
export async function readBankItem(
  hma: HmaConnection,
  bankName: string,
  bankContentId: number,
): Promise<BankItem | undefined> {
  const content = await getBankContent(hma, bankName, bankContentId);
  return content === undefined
    ? undefined
    : bankItemFromMetadata(bankContentId, content.metadata);
}

class MissingBankItem extends Error {}

/**
 * readBankItem, cached for this process: banked frames' metadata never
 * changes, and ids are not reused. Missing items and errors are not cached.
 */
export function cachedBankItemReader(hma: HmaConnection) {
  const read = cached<readonly [string, number], BankItem>({
    producer: async ([bankName, bankContentId]) => {
      const item = await readBankItem(hma, bankName, bankContentId);
      if (item === undefined) {
        throw new MissingBankItem();
      }
      return item;
    },
    directives: { freshUntilAge: 60 * 60 },
    numItemsLimit: 10_000,
    collapseOverlappingRequestsTime: BANK_CONTENT_TIMEOUT_MS / 1000,
  });
  const bankItem = async (
    bankName: string,
    bankContentId: number,
  ): Promise<BankItem | undefined> =>
    read([bankName, bankContentId]).catch((error: unknown) => {
      if (error instanceof MissingBankItem) {
        return undefined;
      }
      throw error;
    });
  return Object.assign(bankItem, { close: async () => read.close() });
}

/** A bank item with its metadata, or undefined if it was deleted. */
async function getBankContent(
  hma: HmaConnection,
  bankName: string,
  bankContentId: number,
): Promise<{ metadata?: unknown } | undefined> {
  const response = await hma.fetchHTTP({
    url: `${hma.hmaServiceUrl}/c/bank/${encodeURIComponent(bankName)}/content/${bankContentId}`,
    isUntrustedUrl: false,
    method: 'get',
    handleResponseBody: 'as-json',
    timeoutMs: BANK_CONTENT_TIMEOUT_MS,
  });
  if (response.status === 404) {
    return undefined;
  }
  throwUnlessOk(response, 'Failed to read bank content');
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
  const response = await limitVideos(async () =>
    hma.fetchHTTP({
      url: `${hma.hmaServiceUrl}/v/bank/${encodeURIComponent(hmaBankName)}${query}`,
      isUntrustedUrl: false,
      method: 'post',
      // undici adds the multipart boundary itself when serializing the FormData.
      body: formData,
      handleResponseBody: 'as-json',
      timeoutMs: videoTimeoutMs(),
    }),
  );
  throwUnlessOk(response, 'Failed to add the video to the bank');
  const { content_id: contentId, items } = (response.body ?? {}) as {
    content_id?: unknown;
    items?: unknown;
  };
  if (typeof contentId !== 'string' || !Array.isArray(items)) {
    throw new Error('HMA returned a malformed answer for the banked video');
  }
  return { contentId, items: items as BankedVideo['items'] };
}
