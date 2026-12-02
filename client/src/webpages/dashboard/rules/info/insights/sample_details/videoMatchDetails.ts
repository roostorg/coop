/** Reads and formats the match details VIDEO_CLIP_MATCH stores in matchedValue. */

export interface VideoMatchDetails {
  matchedBanks: string[];
  bestMatch: {
    bank: string;
    item: { type: 'video' | 'image' };
    matchedFrames: number;
    /** Positions in seconds: `at` in the submitted video, `bankedAt` in the banked one. */
    frames: { at: number; bankedAt?: number; distance: number }[];
  };
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** The details, or undefined if `matchedValue` does not hold them. */
export function parseVideoMatchDetails(
  matchedValue: string | null | undefined,
): VideoMatchDetails | undefined {
  if (!matchedValue) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(matchedValue);
  } catch {
    return undefined;
  }
  const { matchedBanks, bestMatch } = (parsed ?? {}) as Partial<
    Record<keyof VideoMatchDetails, unknown>
  >;
  const best = bestMatch as Partial<VideoMatchDetails['bestMatch']> | undefined;
  if (
    !Array.isArray(matchedBanks) ||
    !matchedBanks.every((bank) => typeof bank === 'string') ||
    typeof best?.bank !== 'string' ||
    (best.item?.type !== 'video' && best.item?.type !== 'image') ||
    !isFiniteNumber(best.matchedFrames) ||
    !Array.isArray(best.frames) ||
    !(best.frames as unknown[]).every((entry) => {
      const frame = entry as Partial<
        VideoMatchDetails['bestMatch']['frames'][number]
      > | null;
      return (
        isFiniteNumber(frame?.at) &&
        isFiniteNumber(frame.distance) &&
        (frame.bankedAt === undefined || isFiniteNumber(frame.bankedAt))
      );
    })
  ) {
    return undefined;
  }
  return parsed as VideoMatchDetails;
}

/** A position in a video as m:ss, or h:mm:ss from an hour on. */
export function formatVideoTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = String(total % 60).padStart(2, '0');
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${secs}`
    : `${minutes}:${secs}`;
}

/** One line per reported frame, with its time in both videos. */
export function describeMatchedFrames(details: VideoMatchDetails): string[] {
  return details.bestMatch.frames.map((frame) =>
    frame.bankedAt === undefined
      ? formatVideoTime(frame.at)
      : `${formatVideoTime(frame.at)} matches ${formatVideoTime(frame.bankedAt)} of the banked video`,
  );
}

/** A one-line summary of the best match. */
export function summarizeVideoMatch(details: VideoMatchDetails): string {
  const { bank, item, matchedFrames } = details.bestMatch;
  const frames = `${matchedFrames} frame${matchedFrames === 1 ? '' : 's'}`;
  return item.type === 'video'
    ? `${frames} matched a video in ${bank}`
    : `${frames} matched an image in ${bank}`;
}
