import { ScalarTypes } from '@roostorg/coop-types';
import _ from 'lodash';

import type { Dependencies } from '../../../iocContainer/index.js';
import { jsonStringify } from '../../../utils/encoding.js';
import { makeSignalPermanentError } from '../../../utils/errors.js';
import { HmaRequestError, type VideoMatch } from '../../hmaService/index.js';
import { SignalPricingStructure as SignalPricingStructureType } from '../types/SignalPricingStructure.js';
import { SignalType } from '../types/SignalType.js';
import {
  bankDisplayName,
  clipBanksOrThrow,
  clipDisabledInfo,
} from './clipSignals.js';
import SignalBase, {
  type SignalInput,
  type SignalResult,
} from './SignalBase.js';

// The closest frames of the best match reported, however long the video.
const MAX_REPORTED_FRAMES = 10;

/** Where the best match was found, stored as JSON in matchedValue. */
export interface VideoClipMatchDetails {
  /** Display names of the banks with any match. */
  matchedBanks: string[];
  bestMatch: {
    bank: string;
    /**
     * The banked video or image, by the file name it was banked under and the
     * HMA bank item id (for a video, that of its closest matched frame). Not
     * its SHA-256, which would identify banked content beyond this deployment.
     */
    item: { type: 'video' | 'image'; fileName?: string; bankItemId: number };
    matchedFrames: number;
    /** Seconds into the submitted (`at`) and banked (`bankedAt`) video. */
    frames: { at: number; bankedAt?: number; distance: number }[];
  };
}

// HMA refused the video (bad URL or file, too large, too slow to process), so retrying cannot help.
const REJECTED_VIDEO_STATUSES = [400, 413, 422];

function describeBestMatch(
  best: VideoMatch,
  bankName: (hmaName: string) => string,
): VideoClipMatchDetails['bestMatch'] {
  const byDistance = [...best.frames].sort((a, b) => a.distance - b.distance);
  const closest = byDistance
    .slice(0, MAX_REPORTED_FRAMES)
    .sort((a, b) => a.querySeconds - b.querySeconds);
  return {
    bank: bankName(best.bank),
    item: {
      type: best.item.type,
      ...(best.item.fileName !== undefined
        ? { fileName: best.item.fileName }
        : {}),
      bankItemId: byDistance[0].bankContentId,
    },
    matchedFrames: best.frames.length,
    frames: closest.map((frame) => ({
      at: _.round(frame.querySeconds, 1),
      ...(frame.bankedSeconds !== undefined
        ? { bankedAt: _.round(frame.bankedSeconds, 1) }
        : {}),
      distance: _.round(frame.distance, 3),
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
      'banked image) adds to the score, more the closer it is (an identical ' +
      'frame adds 1), and the score stops at 1: one identical frame or ' +
      'several close ones reach it. Any part of a video can match any part ' +
      'of a banked one. ' +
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

  override async getDisabledInfo() {
    return clipDisabledInfo(this.hmaService);
  }

  override get eligibleInputs() {
    return [ScalarTypes.VIDEO];
  }

  override get needsMatchingValues() {
    return true;
  }

  /** Frame selection is costly, so rules evaluate this after cheaper conditions. */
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

    const banks = clipBanksOrThrow(matchingValues, this.hmaService);
    const url = (value.value as { url?: unknown } | null)?.url;
    if (typeof url !== 'string' || url === '') {
      throw makeSignalPermanentError('This video has no URL', {
        detail: 'The video field holds no URL that HMA could fetch.',
        shouldErrorSpan: false,
      });
    }

    // Other HMA errors are not a "no match"; let the engine retry them.
    const frames = await this.hmaService
      .selectVideoFrames(url)
      .catch((error: unknown) => {
        if (
          error instanceof HmaRequestError &&
          REJECTED_VIDEO_STATUSES.includes(error.status)
        ) {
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

    const bankName = (hmaName: string) => bankDisplayName(banks, hmaName);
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
