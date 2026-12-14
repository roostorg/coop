import { type ScalarTypes } from '@roostorg/coop-types';
import { vi } from 'vitest';

import { jsonParse, type JsonOf } from '../../../utils/encoding.js';
import {
  HmaRequestError,
  type HashBank,
  type HmaService,
  type VideoMatch,
} from '../../hmaService/index.js';
import { type SignalInput } from './SignalBase.js';
import VideoClipMatch, {
  type VideoClipMatchDetails,
} from './VideoClipMatch.js';

type MatchSignalInput = SignalInput<ScalarTypes['VIDEO'], true>;

const URL = 'https://videos.example/a.mp4';
const FRAMES = [0, 1, 2].map((i) => ({
  index: i * 10,
  seconds: i,
  clipFloat: 'ab'.repeat(2048),
}));

function makeBank(overrides: Partial<HashBank> = {}): HashBank {
  return {
    id: 1,
    name: 'Video Bank',
    hma_name: 'ORG_VIDEO_BANK',
    description: null,
    enabled_ratio: 1,
    org_id: 'org-1',
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides,
  };
}

const videoBank = makeBank();
const otherBank = makeBank({
  id: 2,
  name: 'Other Bank',
  hma_name: 'ORG_OTHER_BANK',
});

const VIDEO_MATCH: VideoMatch = {
  bank: 'ORG_VIDEO_BANK',
  item: {
    type: 'video',
    contentId: 'sha-of-banked-video',
    fileName: 'known.mp4',
  },
  score: 1.4,
  frames: [
    {
      querySeconds: 3.25,
      bankContentId: 41,
      bankedSeconds: 72.04,
      distance: 0.0312,
    },
    { querySeconds: 5, bankContentId: 42, bankedSeconds: 74, distance: 0.03 },
  ],
  closestDistance: 0.03,
};

function makeSignal(
  hma: Partial<
    Pick<HmaService, 'isClipEnabled' | 'selectVideoFrames' | 'findVideoMatches'>
  > = {},
) {
  const hmaService = {
    isClipEnabled: vi.fn().mockReturnValue(true),
    selectVideoFrames: vi.fn().mockResolvedValue(FRAMES),
    findVideoMatches: vi.fn().mockResolvedValue([]),
    ...hma,
  };
  return {
    signal: new VideoClipMatch(hmaService as unknown as HmaService),
    hmaService,
  };
}

const makeInput = (
  video: Record<string, unknown> | null,
  banks: HashBank[],
): MatchSignalInput =>
  ({
    value: { type: 'VIDEO', value: video },
    matchingValues: banks,
    orgId: 'org-1',
    actionPenalties: undefined,
  }) as unknown as MatchSignalInput;

const details = (matchedValue: string | undefined) =>
  jsonParse(matchedValue as JsonOf<VideoClipMatchDetails>);

describe('VideoClipMatchSignal', () => {
  describe('scoring', () => {
    it('scores the best match and says where in both videos it matched', async () => {
      const { signal, hmaService } = makeSignal({
        findVideoMatches: vi.fn().mockResolvedValue([VIDEO_MATCH]),
      });

      const result = await signal.run(makeInput({ url: URL }, [videoBank]));

      expect(result.outputType).toEqual({ scalarType: 'NUMBER' });
      expect(result.score).toBe(1.4);
      expect(details(result.matchedValue)).toEqual({
        matchedBanks: ['Video Bank'],
        bestMatch: {
          bank: 'Video Bank',
          // Named by its file name and the item of its closest frame, not its SHA-256.
          item: { type: 'video', fileName: 'known.mp4', bankItemId: 42 },
          matchedFrames: 2,
          frames: [
            { at: 3.3, bankedAt: 72, distance: 0.031 },
            { at: 5, bankedAt: 74, distance: 0.03 },
          ],
        },
      });
      expect(hmaService.selectVideoFrames).toHaveBeenCalledWith(URL);
      expect(hmaService.findVideoMatches).toHaveBeenCalledWith(
        ['ORG_VIDEO_BANK'],
        FRAMES,
      );
    });

    it('reports a banked image without positions in it', async () => {
      const { signal } = makeSignal({
        findVideoMatches: vi.fn().mockResolvedValue([
          {
            bank: 'ORG_VIDEO_BANK',
            item: { type: 'image', bankContentId: 9 },
            score: 0.6,
            frames: [{ querySeconds: 2, bankContentId: 9, distance: 0.04 }],
            closestDistance: 0.04,
          },
        ]),
      });
      const result = await signal.run(makeInput({ url: URL }, [videoBank]));
      expect(details(result.matchedValue).bestMatch).toEqual({
        bank: 'Video Bank',
        item: { type: 'image', bankItemId: 9 },
        matchedFrames: 1,
        frames: [{ at: 2, distance: 0.04 }],
      });
    });

    it('reports the 10 closest frames of a long match, in video order', async () => {
      const frames = Array.from({ length: 15 }, (_, i) => ({
        querySeconds: i,
        bankContentId: 100 + i,
        bankedSeconds: i,
        // frames 0-4 are the farthest
        distance: i < 5 ? 0.09 : 0.01,
      }));
      const { signal } = makeSignal({
        findVideoMatches: vi
          .fn()
          .mockResolvedValue([{ ...VIDEO_MATCH, frames, score: 5 }]),
      });
      const result = await signal.run(makeInput({ url: URL }, [videoBank]));
      const { bestMatch } = details(result.matchedValue);
      expect(bestMatch.matchedFrames).toBe(15);
      expect(bestMatch.frames.map((f) => f.at)).toEqual([
        5, 6, 7, 8, 9, 10, 11, 12, 13, 14,
      ]);
    });

    // findVideoMatches already ranks its answer, so the signal reports the first match.
    it('names every bank that matched and reports the first match as the best', async () => {
      const { signal, hmaService } = makeSignal({
        findVideoMatches: vi
          .fn()
          .mockResolvedValue([
            { ...VIDEO_MATCH, bank: 'ORG_OTHER_BANK' },
            VIDEO_MATCH,
            { ...VIDEO_MATCH, score: 0.2 },
          ]),
      });
      const result = await signal.run(
        makeInput({ url: URL }, [videoBank, otherBank]),
      );
      expect(hmaService.findVideoMatches).toHaveBeenCalledWith(
        ['ORG_VIDEO_BANK', 'ORG_OTHER_BANK'],
        FRAMES,
      );
      const parsed = details(result.matchedValue);
      expect(parsed.matchedBanks).toEqual(['Other Bank', 'Video Bank']);
      expect(parsed.bestMatch.bank).toBe('Other Bank');
    });

    it('scores 0 with no details when nothing matched', async () => {
      const { signal } = makeSignal();
      const result = await signal.run(makeInput({ url: URL }, [videoBank]));
      expect(result.score).toBe(0);
      expect(result.matchedValue).toBeUndefined();
    });

    it('scores 0 for a video of only junk frames', async () => {
      const { signal, hmaService } = makeSignal({
        selectVideoFrames: vi.fn().mockResolvedValue([]),
      });
      const result = await signal.run(makeInput({ url: URL }, [videoBank]));
      expect(result.score).toBe(0);
      expect(hmaService.findVideoMatches).toHaveBeenCalledWith(
        ['ORG_VIDEO_BANK'],
        [],
      );
    });
  });

  describe('when no score can be determined', () => {
    const expectPermanentError = async (
      promise: Promise<unknown>,
      title: string,
    ) => {
      await expect(promise).rejects.toMatchObject({
        name: 'SignalPermanentError',
        title,
      });
    };

    it('is a permanent error when no banks were selected', async () => {
      const { signal, hmaService } = makeSignal();
      await expectPermanentError(
        signal.run(makeInput({ url: URL }, [])),
        'No hash banks were selected',
      );
      expect(hmaService.selectVideoFrames).not.toHaveBeenCalled();
    });

    it('is a permanent error when CLIP is not deployed', async () => {
      const { signal, hmaService } = makeSignal({
        isClipEnabled: vi.fn().mockReturnValue(false),
      });
      await expectPermanentError(
        signal.run(makeInput({ url: URL }, [videoBank])),
        'CLIP is not available',
      );
      expect(hmaService.selectVideoFrames).not.toHaveBeenCalled();
    });

    it.each([
      ['no value', null],
      ['no URL', {}],
      ['an empty URL', { url: '' }],
    ])('is a permanent error for a video with %s', async (_name, video) => {
      const { signal } = makeSignal();
      await expectPermanentError(
        signal.run(makeInput(video, [videoBank])),
        'This video has no URL',
      );
    });

    it.each([
      ['The file is not a readable video', 400],
      ['Video too large', 413],
      ['The video took longer than HMA_VIDEO_DEADLINE_SECONDS', 422],
    ])(
      "is a permanent error, with HMA's reason, for %s (%d)",
      async (message, status) => {
        const { signal } = makeSignal({
          selectVideoFrames: vi
            .fn()
            .mockRejectedValue(new HmaRequestError(message, status)),
        });
        await expect(
          signal.run(makeInput({ url: URL }, [videoBank])),
        ).rejects.toMatchObject({
          name: 'SignalPermanentError',
          title: 'HMA could not use this video',
          detail: `${message}: status=${status}`,
        });
      },
    );

    it.each([502, 503, 504])(
      'passes other HMA failures (%d) on, so the engine can retry them',
      async (status) => {
        const failure = new HmaRequestError('Failed to fetch URL', status);
        const { signal } = makeSignal({
          selectVideoFrames: vi.fn().mockRejectedValue(failure),
        });
        await expect(
          signal.run(makeInput({ url: URL }, [videoBank])),
        ).rejects.toBe(failure);
      },
    );
  });

  describe('getDisabledInfo', () => {
    it('is disabled with a pointer to the guide when CLIP is off', async () => {
      const { signal } = makeSignal({
        isClipEnabled: vi.fn().mockReturnValue(false),
      });
      expect(await signal.getDisabledInfo()).toMatchObject({
        disabled: true,
        disabledMessage: expect.stringContaining('HMA with CLIP'),
      });
    });

    it('is enabled when CLIP is on', async () => {
      const { signal } = makeSignal();
      expect(await signal.getDisabledInfo()).toEqual({ disabled: false });
    });
  });

  it('runs on video fields and needs banks', () => {
    const { signal } = makeSignal();
    expect(signal.eligibleInputs).toEqual(['VIDEO']);
    expect(signal.needsMatchingValues).toBe(true);
  });
});
