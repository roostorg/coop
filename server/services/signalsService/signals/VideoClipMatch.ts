import { ScalarTypes } from '@roostorg/coop-types';

import type { Dependencies } from '../../../iocContainer/index.js';
import { jsonStringify } from '../../../utils/encoding.js';
import { makeSignalPermanentError } from '../../../utils/errors.js';
import type { HashBank } from '../../hmaService/dbTypes.js';
import { VideoRejectedError, type VideoMatch } from '../../hmaService/index.js';
import { SignalPricingStructure as SignalPricingStructureType } from '../types/SignalPricingStructure.js';
import { SignalType } from '../types/SignalType.js';
import SignalBase, {
  type SignalInput,
  type SignalResult,
} from './SignalBase.js';

// At most this many matched frames are reported for the best match, the
// closest ones, so the details stay short however long the video is.
const MAX_REPORTED_FRAMES = 10;

/**
 * Where the best match was found, stored in the condition result's
 * matchedValue (as JSON) so reviewers can see it next to the score.
 */
export interface VideoClipMatchDetails {
  /** Every selected bank that matched at least one frame, by display name. */
  matchedBanks: string[];
  bestMatch: {
    bank: string;
    /** A banked video, by the SHA-256 it was banked under, or an image. */
    item: { type: 'video'; contentId: string } | { type: 'image' };
    matchedFrames: number;
    /**
     * The closest matched frames, in video order: `at` is the position in
     * the submitted video and `bankedAt` in the banked video, in seconds.
     */
    frames: { at: number; bankedAt?: number; distance: number }[];
  };
}

const round = (value: number, digits: number) =>
  Math.round(value * 10 ** digits) / 10 ** digits;

function describeBestMatch(
  best: VideoMatch,
  bankName: (hmaName: string) => string,
): VideoClipMatchDetails['bestMatch'] {
  const closest = [...best.frames]
    .sort((a, b) => a.distance - b.distance)
    .slice(0, MAX_REPORTED_FRAMES)
    .sort((a, b) => a.querySeconds - b.querySeconds);
  return {
    bank: bankName(best.bank),
    item:
      best.item.type === 'video'
        ? { type: 'video', contentId: best.item.contentId }
        : { type: 'image' },
    matchedFrames: best.frames.length,
    frames: closest.map((frame) => ({
      at: round(frame.querySeconds, 1),
      ...(frame.bankedSeconds !== undefined
        ? { bankedAt: round(frame.bankedSeconds, 1) }
        : {}),
      distance: round(frame.distance, 3),
    })),
  };
}

export default class VideoClipMatchSignal extends SignalBase<
  ScalarTypes['VIDEO'],
  { scalarType: ScalarTypes['NUMBER'] }
> {
  constructor(private readonly hmaService: Dependencies['HMAHashBankService']) {
    super();
  }

  override get id() {
    return { type: SignalType.VIDEO_CLIP_MATCH };
  }

  override get outputType() {
    return { scalarType: ScalarTypes.NUMBER };
  }

  override get displayName() {
    return 'Video similarity (CLIP)';
  }

  override get description() {
    return (
      'Compares what a video shows with the videos and images in the selected ' +
      'banks, using a few distinct key frames of the video. Each key frame ' +
      'that is at least 90% similar to a frame of a banked video (or to a ' +
      'banked image) adds up to 1 to the score, more the closer it is, so the ' +
      'score is roughly how many frames matched closely: 2 means about two ' +
      'good frames. Any part of a video can match any part of a banked one. ' +
      'The score is for the best-matching banked video or image, and the ' +
      'details show where in both videos the frames matched. Videos with ' +
      'no match, or with only black, blank or blurry frames, score 0.'
    );
  }

  override get supportedLanguages() {
    return 'ALL' as const;
  }

  get pricingStructure(): SignalPricingStructureType {
    return SignalPricingStructureType.FREE;
  }

  /**
   * The signal is listed everywhere, but only works where the operator has
   * deployed HMA with CLIP and set HMA_CLIP_ENABLED.
   */
  override async getDisabledInfo() {
    return this.hmaService.isClipEnabled()
      ? { disabled: false as const }
      : {
          disabled: true as const,
          disabledMessage:
            'CLIP is not enabled on this deployment. See the "HMA with CLIP" guide in the docs to turn it on.',
        };
  }

  override get eligibleInputs() {
    return [ScalarTypes.VIDEO];
  }

  override get needsMatchingValues() {
    return true;
  }

  /**
   * The most expensive built-in signal: HMA downloads and decodes the video
   * and runs CLIP on its key frames before any lookup, so rules evaluate it
   * after cheaper conditions.
   */
  override getCost() {
    return 100;
  }

  override get allowedInAutomatedRules() {
    return true;
  }

  override get eligibleSubcategories() {
    return [];
  }

  override get needsActionPenalties() {
    return false;
  }

  override get docsUrl() {
    return null;
  }

  override get recommendedThresholds() {
    return null;
  }

  override get integration() {
    return null;
  }

  override async run(
    input: SignalInput<ScalarTypes['VIDEO'], true>,
  ): Promise<SignalResult<{ scalarType: ScalarTypes['NUMBER'] }>> {
    const { value, matchingValues } = input;

    // The banks are already loaded and cached by the execution service.
    const banks = matchingValues as unknown as HashBank[];

    // Each of these is a case where no score can be determined, so retrying
    // cannot help. They are expected, so they do not mark the span as failed.
    if (banks.length === 0) {
      throw makeSignalPermanentError('No hash banks were selected', {
        detail: 'This signal needs at least one hash bank to compare with.',
        shouldErrorSpan: false,
      });
    }
    if (!this.hmaService.isClipEnabled()) {
      throw makeSignalPermanentError('CLIP is not available', {
        detail: 'This deployment has not enabled CLIP (HMA_CLIP_ENABLED).',
        shouldErrorSpan: false,
      });
    }
    const url = (value.value as { url?: unknown } | null)?.url;
    if (typeof url !== 'string' || url === '') {
      throw makeSignalPermanentError('This video has no URL', {
        detail: 'The video field holds no URL that HMA could fetch.',
        shouldErrorSpan: false,
      });
    }

    // Any other error from HMA (it is down, or timed out) is deliberately not
    // caught: it is not a reason to say there is no match, and the engine may
    // retry it.
    const { frames } = await this.hmaService
      .selectVideoFrames(url)
      .catch((error: unknown) => {
        if (error instanceof VideoRejectedError) {
          throw makeSignalPermanentError('HMA could not use this video', {
            detail: error.message,
            shouldErrorSpan: false,
          });
        }
        throw error;
      });

    // A video of only junk frames has nothing to compare: no match.
    const matches = await this.hmaService.findVideoMatches(
      banks.map((bank) => bank.hma_name),
      frames,
    );
    const best = matches.at(0);
    if (best === undefined) {
      return { score: 0, outputType: { scalarType: ScalarTypes.NUMBER } };
    }

    const bankName = (hmaName: string) =>
      banks.find((bank) => bank.hma_name === hmaName)?.name ?? hmaName;
    const details: VideoClipMatchDetails = {
      matchedBanks: [...new Set(matches.map((m) => bankName(m.bank)))],
      bestMatch: describeBestMatch(best, bankName),
    };
    return {
      score: best.score,
      outputType: { scalarType: ScalarTypes.NUMBER },
      matchedValue: jsonStringify(details),
    };
  }
}
