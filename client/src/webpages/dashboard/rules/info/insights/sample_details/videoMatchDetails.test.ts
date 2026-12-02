import {
  describeMatchedFrames,
  formatVideoTime,
  parseVideoMatchDetails,
  summarizeVideoMatch,
  type VideoMatchDetails,
} from './videoMatchDetails';

const VIDEO_DETAILS: VideoMatchDetails = {
  matchedBanks: ['Video Bank'],
  bestMatch: {
    bank: 'Video Bank',
    item: { type: 'video' },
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
    item: { type: 'image' },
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
  it('says where each frame matched in both videos', () => {
    expect(summarizeVideoMatch(VIDEO_DETAILS)).toBe(
      '2 frames matched a video in Video Bank',
    );
    expect(describeMatchedFrames(VIDEO_DETAILS)).toEqual([
      '0:03 matches 1:12 of the banked video',
      '1:05 matches 1:02:05 of the banked video',
    ]);
  });

  it('says where a banked image matched in the video', () => {
    expect(summarizeVideoMatch(IMAGE_DETAILS)).toBe(
      '1 frame matched an image in Image Bank',
    );
    expect(describeMatchedFrames(IMAGE_DETAILS)).toEqual(['0:02']);
  });
});
