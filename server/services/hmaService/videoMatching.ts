/**
 * Semantic video matching against HMA's CLIP banks: asks the CLIP image for a
 * video's key frames, looks each frame up, and ranks the banked videos (and
 * images) they matched. See docs/integrations/hma-clip.md.
 *
 * A video is a set of key frames, each with a CLIP embedding. Every frame is
 * looked up on its own, and the matches are grouped by what the matched bank
 * item belongs to: a banked video (all its frames share the video's
 * content_id) or a banked image (one item, a video of one frame). Within a
 * group, each query frame counts once, at its closest match, so a long static
 * shot cannot outweigh the rest of the video, and the group's score is the sum
 * of (1 - distance / maxDistance) over its query frames. A score near N
 * means about N query frames matched closely; a frame at the cutoff adds
 * nothing.
 */

import pLimit from 'p-limit';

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
  bank: string;
  bankContentId: number;
  distance: number;
}

/** What a matched bank item belongs to. */
export type MatchedItem =
  | { type: 'video'; contentId: string }
  | { type: 'image'; bankContentId: number };

export interface VideoMatch {
  bank: string;
  item: MatchedItem;
  score: number;
  /** Query frames that matched this item at least once. */
  matchedFrames: number;
  closestDistance: number;
}

/**
 * What a bank item belongs to, from the metadata HMA stores with it. Frames of
 * a banked video carry the video's content_id and a frame_index; anything
 * else is a single image.
 */
export function matchedItemFromMetadata(
  bankContentId: number,
  metadata: unknown,
): MatchedItem {
  if (typeof metadata === 'object' && metadata !== null) {
    const { content_id: contentId, json } = metadata as {
      content_id?: unknown;
      json?: unknown;
    };
    const isFrame =
      typeof json === 'object' &&
      json !== null &&
      typeof (json as { frame_index?: unknown }).frame_index === 'number';
    if (isFrame && typeof contentId === 'string' && contentId !== '') {
      return { type: 'video', contentId };
    }
  }
  return { type: 'image', bankContentId };
}

// Scores that differ by less than this are a tie: sums of floating point
// terms can differ in the last bit depending on the order they are added in.
const SCORE_TOLERANCE = 1e-9;

function itemKey(bank: string, item: MatchedItem) {
  return item.type === 'video'
    ? `${bank}\u0000video\u0000${item.contentId}`
    : `${bank}\u0000image\u0000${item.bankContentId}`;
}

/**
 * Groups frame matches by the bank item they belong to and ranks the groups:
 * highest score first, then the closest single frame, then by bank and item so
 * the order never depends on the order of the input. Matches beyond
 * maxDistance are ignored.
 */
export function rankVideoMatches(
  matches: readonly FrameMatch[],
  itemOf: (bank: string, bankContentId: number) => MatchedItem,
  maxDistance: number,
): VideoMatch[] {
  const groups = new Map<
    string,
    { bank: string; item: MatchedItem; closestByFrame: Map<number, number> }
  >();
  for (const match of matches) {
    if (!(match.distance <= maxDistance)) {
      continue;
    }
    const item = itemOf(match.bank, match.bankContentId);
    const key = itemKey(match.bank, item);
    let group = groups.get(key);
    if (group === undefined) {
      group = { bank: match.bank, item, closestByFrame: new Map() };
      groups.set(key, group);
    }
    const previous = group.closestByFrame.get(match.queryFrame);
    if (previous === undefined || match.distance < previous) {
      group.closestByFrame.set(match.queryFrame, match.distance);
    }
  }

  return [...groups.entries()]
    .map(([key, { bank, item, closestByFrame }]) => {
      const distances = [...closestByFrame.values()];
      return {
        key,
        match: {
          bank,
          item,
          score: distances.reduce(
            (sum, distance) => sum + (1 - distance / maxDistance),
            0,
          ),
          matchedFrames: distances.length,
          closestDistance: Math.min(...distances),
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

/** How the video operations reach HMA: through the HMA service's own client. */
export interface HmaVideoClient {
  fetchHTTP: Dependencies['fetchHTTP'];
  hmaServiceUrl: string;
  lookupContent: (options: {
    signal: string;
    signalType: string;
    hmaBankIds: string[];
  }) => Promise<LookupResponse>;
}

// Selecting a video's frames decodes it and runs CLIP on CPU, which can take
// minutes for a long video. Operators can change this with HMA_VIDEO_TIMEOUT_MS.
const DEFAULT_VIDEO_TIMEOUT_MS = 5 * 60_000;

// Frame lookups (and bank item reads) in flight at once for one video, so a
// video with many frames does not flood HMA.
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

/**
 * The frame list /v/frames answers with, checked field by field, since
 * every embedding in it is later sent to HMA as a lookup.
 */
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

/**
 * The key frames of the video at `url`, each with its CLIP embedding, as the
 * CLIP image's /v/frames selects them. A video whose frames are all junk
 * (black, colour bars, blur) has no frames and `noUsableFrames` set. Throws
 * when HMA fails, times out (HMA_VIDEO_TIMEOUT_MS) or answers with something
 * that is not a frame list.
 */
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
  if (!response.ok) {
    throw new Error(`Failed to select video frames: ${response.status}`);
  }
  return parseVideoFrames(response.body);
}

/**
 * Finds the banked videos and images that a video's key frames match, best
 * first (see rankVideoMatches). Each frame is looked up in the given banks
 * only, and only matches within cosine distance 0.10 count. A matched item
 * that has since been deleted from its bank is skipped.
 * @param hmaBankIds HMA names of the banks to look in
 * @param frames The video's key frames, from selectVideoFrames
 */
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
      limit(async () =>
        hma.lookupContent({
          signal: frame.clipFloat,
          signalType: 'clip_float',
          hmaBankIds,
        }),
      ),
    ),
  );
  const matches: FrameMatch[] = lookups.flatMap((lookup, queryFrame) =>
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
  const items = new Map<string, MatchedItem>();
  await Promise.all(
    [...distinct].map(async ([key, { bank, bankContentId }]) =>
      limit(async () => {
        const content = await getBankContent(hma, bank, bankContentId);
        if (content !== undefined) {
          items.set(
            key,
            matchedItemFromMetadata(bankContentId, content.metadata),
          );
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

/**
 * A bank item with the metadata HMA stores for it, or undefined if the item no
 * longer exists.
 */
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
