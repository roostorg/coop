/** Reads and formats the match details VIDEO_CLIP_MATCH stores in matchedValue. */

export interface VideoMatchDetails {
  matchedBanks: string[];
  bestMatch: {
    bank: string;
    /** Named by its file name if it was banked with one, else by its bank item. */
    item: { type: 'video' | 'image'; fileName?: string; bankItemId: number };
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
    (best.item.fileName !== undefined &&
      typeof best.item.fileName !== 'string') ||
    !isFiniteNumber(best.item.bankItemId) ||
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

/** The banked video or image: its file name, else its bank item. */
export function bankedName({
  fileName,
  bankItemId,
}: VideoMatchDetails['bestMatch']['item']) {
  return fileName ?? `item ${bankItemId}`;
}

/** One row per reported frame: its time in the submitted and the banked video. */
export function matchedFrameRows(
  details: VideoMatchDetails,
): { submitted: string; banked?: string }[] {
  return details.bestMatch.frames.map((frame) => ({
    submitted: formatVideoTime(frame.at),
    ...(frame.bankedAt !== undefined
      ? { banked: formatVideoTime(frame.bankedAt) }
      : {}),
  }));
}
