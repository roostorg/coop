import {
  bankedName,
  formatVideoTime,
  matchedFrameRows,
  parseVideoMatchDetails,
  type VideoMatchDetails,
} from './videoMatchDetails';

const VIDEO_DETAILS: VideoMatchDetails = {
  matchedBanks: ['Video Bank'],
  bestMatch: {
    bank: 'Video Bank',
    item: { type: 'video', fileName: 'known.mp4', bankItemId: 42 },
    matchedFrames: 2,
    frames: [
      { at: 3.3, bankedAt: 72, distance: 0.031 },
      { at: 65, bankedAt: 3725, distance: 0.03 },
    ],
  },
};

const IMAGE_DETAILS: VideoMatchDetails = {
  matchedBanks: ['Image Bank'],
  bestMatch: {
    bank: 'Image Bank',
    item: { type: 'image', bankItemId: 9 },
    matchedFrames: 1,
    frames: [{ at: 2, distance: 0.04 }],
  },
};

describe('parseVideoMatchDetails', () => {
  it('reads the details the video signal stores', () => {
    expect(parseVideoMatchDetails(JSON.stringify(VIDEO_DETAILS))).toEqual(
      VIDEO_DETAILS,
    );
    expect(parseVideoMatchDetails(JSON.stringify(IMAGE_DETAILS))).toEqual(
      IMAGE_DETAILS,
    );
  });

  it.each([
    ['nothing', undefined],
    ['an empty string', ''],
    ['text that is not JSON', 'Video Bank'],
    ['JSON null', 'null'],
    ['the image signal details', JSON.stringify({ matchedBanks: ['A'] })],
    [
      'a frame without a position',
      JSON.stringify({
        ...VIDEO_DETAILS,
        bestMatch: { ...VIDEO_DETAILS.bestMatch, frames: [{ distance: 0.1 }] },
      }),
    ],
    [
      'a frame that is null',
      JSON.stringify({
        ...VIDEO_DETAILS,
        bestMatch: { ...VIDEO_DETAILS.bestMatch, frames: [null] },
      }),
    ],
    [
      'a file name that is not text',
      JSON.stringify({
        ...VIDEO_DETAILS,
        bestMatch: {
          ...VIDEO_DETAILS.bestMatch,
          item: { type: 'video', fileName: 3 },
        },
      }),
    ],
    [
      'no bank item',
      JSON.stringify({
        ...VIDEO_DETAILS,
        bestMatch: { ...VIDEO_DETAILS.bestMatch, item: { type: 'video' } },
      }),
    ],
    [
      'an unknown item type',
      JSON.stringify({
        ...VIDEO_DETAILS,
        bestMatch: { ...VIDEO_DETAILS.bestMatch, item: { type: 'audio' } },
      }),
    ],
  ])('returns undefined for %s', (_name, value) => {
    expect(parseVideoMatchDetails(value)).toBeUndefined();
  });
});

describe('formatVideoTime', () => {
  it.each([
    [0, '0:00'],
    [3.9, '0:03'],
    [72, '1:12'],
    [3725, '1:02:05'],
    [-1, '0:00'],
  ])('formats %d seconds as %s', (seconds, text) => {
    expect(formatVideoTime(seconds)).toBe(text);
  });
});

describe('describing a match', () => {
  it('names the banked video by its file name, else by its bank item', () => {
    expect(bankedName(VIDEO_DETAILS.bestMatch.item)).toBe('known.mp4');
    expect(bankedName(IMAGE_DETAILS.bestMatch.item)).toBe('item 9');
  });

  it('gives each frame its time in both videos, or only the submitted one for an image', () => {
    expect(matchedFrameRows(VIDEO_DETAILS)).toEqual([
      { submitted: '0:03', banked: '1:12' },
      { submitted: '1:05', banked: '1:02:05' },
    ]);
    expect(matchedFrameRows(IMAGE_DETAILS)).toEqual([{ submitted: '0:02' }]);
  });
});
