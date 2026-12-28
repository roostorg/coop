import { vi, type Mock } from 'vitest';

import { HmaRequestError } from './errors.js';
import type { LookupResponse } from './index.js';
import {
  addVideoToBank,
  bankItemFromMetadata,
  cachedBankItemReader,
  findVideoMatches,
  rankVideoMatches,
  readBankItem,
  selectVideoFrames,
  type BankItem,
  type FrameMatch,
  type HmaVideoClient,
} from './videoMatching.js';

// Bank items 1-3 are frames of video "v1" at 10, 20 and 30 s, 4 is a frame of
// "v2" at 5 s, and 5 is an image.
const BANK_ITEMS: Record<number, BankItem> = {
  1: { item: { type: 'video', contentId: 'v1' }, seconds: 10 },
  2: { item: { type: 'video', contentId: 'v1' }, seconds: 20 },
  3: { item: { type: 'video', contentId: 'v1' }, seconds: 30 },
  4: { item: { type: 'video', contentId: 'v2' }, seconds: 5 },
  5: { item: { type: 'image', bankContentId: 5 } },
};
const ITEMS = Object.fromEntries(
  Object.entries(BANK_ITEMS).map(([id, { item }]) => [id, item]),
);

function bankItemOf(_bank: string, id: number) {
  return BANK_ITEMS[id];
}

// Query frame n is at 2n seconds.
function match(
  queryFrame: number,
  bankContentId: number,
  distance: number,
  bank = 'BANK_A',
): FrameMatch {
  return {
    queryFrame,
    querySeconds: queryFrame * 2,
    bank,
    bankContentId,
    distance,
  };
}

function rank(matches: FrameMatch[]) {
  return rankVideoMatches(matches, bankItemOf);
}

describe('rankVideoMatches', () => {
  it('groups the frames of one banked video and sums 1 - distance / max per query frame', () => {
    const [v1] = rank([match(0, 1, 0.06), match(1, 2, 0.07)]);
    expect(v1.item).toEqual({ type: 'video', contentId: 'v1' });
    expect(v1.frames).toHaveLength(2);
    expect(v1.score).toBeCloseTo(0.4 + 0.3);
    expect(v1.closestDistance).toBe(0.06);
  });

  it('caps the score at 1', () => {
    const [v1] = rank([match(0, 1, 0.02), match(1, 2, 0.05)]);
    expect(v1.score).toBe(1);
    expect(v1.frames).toHaveLength(2);
  });

  it('counts each query frame once per video, at its closest match', () => {
    // query frame 0 matches three frames of v1; only the closest one counts
    const [v1] = rank([
      match(0, 1, 0.08),
      match(0, 2, 0.01),
      match(0, 3, 0.05),
    ]);
    expect(v1.frames).toEqual([
      { querySeconds: 0, bankContentId: 2, bankedSeconds: 20, distance: 0.01 },
    ]);
    expect(v1.score).toBeCloseTo(0.9);
  });

  it('records where each query frame matched, in query video order', () => {
    const [v1] = rank([match(2, 1, 0.04), match(0, 3, 0.02)]);
    expect(v1.frames).toEqual([
      { querySeconds: 0, bankContentId: 3, bankedSeconds: 30, distance: 0.02 },
      { querySeconds: 4, bankContentId: 1, bankedSeconds: 10, distance: 0.04 },
    ]);
  });

  it('lets one query frame count for several different videos', () => {
    const ranked = rank([match(0, 1, 0.02), match(0, 4, 0.03)]);
    expect(ranked.map((m) => m.item)).toEqual([ITEMS[1], ITEMS[4]]);
  });

  it('treats a banked image as a video of one frame', () => {
    const [image] = rank([match(0, 5, 0.04), match(1, 5, 0.06)]);
    expect(image.item).toEqual({ type: 'image', bankContentId: 5 });
    expect(image.frames).toEqual([
      { querySeconds: 0, bankContentId: 5, distance: 0.04 },
      { querySeconds: 2, bankContentId: 5, distance: 0.06 },
    ]);
    expect(image.score).toBeCloseTo(0.6 + 0.4);
  });

  it('ranks by score', () => {
    const ranked = rank([
      match(0, 4, 0.07), // v2: score 0.3
      match(0, 1, 0.08),
      match(1, 2, 0.08), // v1: score 0.4
    ]);
    expect(ranked.map((m) => m.item)).toEqual([ITEMS[1], ITEMS[4]]);
  });

  it('lets the closest frame decide between videos at the cap', () => {
    const ranked = rank([
      match(0, 4, 0.0), // v2: one exact frame, score 1
      match(0, 1, 0.03),
      match(1, 2, 0.03),
      match(2, 3, 0.03), // v1: three good frames, 2.1 capped to 1
    ]);
    expect(ranked.map((m) => m.score)).toEqual([1, 1]);
    expect(ranked.map((m) => m.item)).toEqual([ITEMS[4], ITEMS[1]]);
  });

  it('breaks a tie on score by the closest frame', () => {
    const ranked = rank([
      match(0, 1, 0.05),
      match(1, 2, 0.05), // v1: 0.5 + 0.5
      match(0, 4, 0.02),
      match(1, 4, 0.08), // v2: 0.8 + 0.2, closer single frame
    ]);
    expect(ranked[0].score).toBeCloseTo(ranked[1].score);
    expect(ranked.map((m) => m.item)).toEqual([ITEMS[4], ITEMS[1]]);
  });

  it('gives the same order whatever order the matches come in', () => {
    const matches = [
      match(0, 1, 0.05, 'BANK_B'),
      match(0, 1, 0.05, 'BANK_A'),
      match(0, 4, 0.05),
    ];
    const expected = rank(matches);
    expect(rank([...matches].reverse())).toEqual(expected);
    expect(expected.map((m) => m.bank)).toEqual(['BANK_A', 'BANK_A', 'BANK_B']);
  });

  it('keeps the same video in two banks apart', () => {
    const ranked = rank([
      match(0, 1, 0.02, 'BANK_A'),
      match(0, 1, 0.02, 'BANK_B'),
    ]);
    expect(ranked.map((m) => m.bank).sort()).toEqual(['BANK_A', 'BANK_B']);
  });

  it('gives nothing for a frame at the 0.10 cutoff', () => {
    const [v1] = rank([match(0, 1, 0.1)]);
    expect(v1.score).toBe(0);
  });

  it('skips matches of items it knows nothing about', () => {
    expect(rank([match(0, 99, 0.01)])).toEqual([]);
  });

  it('returns nothing for no matches', () => {
    expect(rank([])).toEqual([]);
  });
});

describe('bankItemFromMetadata', () => {
  it('reads a banked video frame from its content_id, frame_index and seconds', () => {
    expect(
      bankItemFromMetadata(7, {
        content_id: 'abc',
        json: { frame_index: 12, seconds: 2.4 },
      }),
    ).toEqual({ item: { type: 'video', contentId: 'abc' }, seconds: 2.4 });
  });

  it('reads the file name a video or image was banked under', () => {
    expect(
      bankItemFromMetadata(7, {
        content_id: 'abc',
        json: { frame_index: 12, seconds: 2.4, file_name: 'known.mp4' },
      }).item,
    ).toEqual({ type: 'video', contentId: 'abc', fileName: 'known.mp4' });
    expect(
      bankItemFromMetadata(7, {
        content_id: 'def',
        json: { file_name: 'known.jpg' },
      }).item,
    ).toEqual({ type: 'image', bankContentId: 7, fileName: 'known.jpg' });
  });

  it('reads a frame without a usable position as a frame of its video', () => {
    expect(
      bankItemFromMetadata(7, {
        content_id: 'abc',
        json: { frame_index: 12, seconds: 'soon' },
      }),
    ).toEqual({ item: { type: 'video', contentId: 'abc' } });
  });

  it.each([
    ['no metadata', undefined],
    ['null metadata', null],
    ['an image with a content_id', { content_id: 'abc' }],
    [
      'a frame_index that is not a number',
      { content_id: 'abc', json: { frame_index: '12' } },
    ],
    ['a frame without a content_id', { json: { frame_index: 12 } }],
    ['an empty content_id', { content_id: '', json: { frame_index: 12 } }],
  ])('treats %s as an image', (_name, metadata) => {
    expect(bankItemFromMetadata(7, metadata)).toEqual({
      item: { type: 'image', bankContentId: 7 },
    });
  });
});

type Res = { ok: boolean; status: number; body: unknown; headers: object };

function ok(body: unknown): Res {
  return { ok: true, status: 200, body, headers: {} };
}

function fail(status: number, body?: unknown): Res {
  return { ok: false, status, body, headers: {} };
}

const HMA_URL = 'http://hma.test';

// Three distinct frame embeddings, so each lookup can be answered per frame.
const FRAME_HASHES = ['aa', 'bb', 'cc'].map((h) => h.repeat(2048));
const FRAMES = FRAME_HASHES.map((clipFloat, i) => ({
  index: i * 10,
  seconds: i,
  clipFloat,
}));
const BANKS = ['COOP_ORG1_A', 'COOP_ORG1_B'];

/**
 * A fake HMA: GET requests are answered from `routes` by path, and lookups
 * from `lookups` by the frame's embedding.
 */
function fakeHma(
  routes: Partial<Record<string, Res>>,
  lookups: Partial<Record<string, LookupResponse>> = {},
) {
  const fetchHTTP: Mock = vi.fn(async (req: { url: string }) => {
    const path = new URL(req.url).pathname.replace(/^\/+/, '/');
    const route = routes[decodeURIComponent(path)];
    if (route === undefined) {
      throw new Error(`Unexpected request: ${path}`);
    }
    return route;
  });
  const lookupContent = vi.fn(async ({ signal }: { signal: string }) =>
    Promise.resolve(lookups[signal] ?? {}),
  );
  const connection = { fetchHTTP: fetchHTTP as never, hmaServiceUrl: HMA_URL };
  const client: HmaVideoClient = {
    ...connection,
    lookupContent,
    bankItem: async (bank, id) => readBankItem(connection, bank, id),
  };
  return { client, fetchHTTP, lookupContent };
}

function requestsTo(fetchHTTP: Mock, pathPart: string) {
  return fetchHTTP.mock.calls
    .map((c) => c[0] as { url: string; timeoutMs?: number })
    .filter((c) => c.url.includes(pathPart));
}

describe('selectVideoFrames', () => {
  const BODY = {
    frames: [
      { index: 0, seconds: 0.5, clip_float: FRAME_HASHES[0] },
      { index: 30, seconds: 3, clip_float: FRAME_HASHES[1] },
    ],
    report: { kept: 2, no_usable_frames: false },
  };

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('asks HMA for the frames of the video at the URL', async () => {
    const { client, fetchHTTP } = fakeHma({ '/v/frames': ok(BODY) });
    expect(
      await selectVideoFrames(client, 'https://videos.example/a b.mp4'),
    ).toEqual([
      { index: 0, seconds: 0.5, clipFloat: FRAME_HASHES[0] },
      { index: 30, seconds: 3, clipFloat: FRAME_HASHES[1] },
    ]);
    const [request] = requestsTo(fetchHTTP, '/v/frames');
    expect(new URL(request.url).searchParams.get('url')).toBe(
      'https://videos.example/a b.mp4',
    );
    expect(request.timeoutMs).toBe(330_000);
  });

  it('takes its timeout from HMA_VIDEO_TIMEOUT_MS', async () => {
    vi.stubEnv('HMA_VIDEO_TIMEOUT_MS', '1000');
    const { client, fetchHTTP } = fakeHma({ '/v/frames': ok(BODY) });
    await selectVideoFrames(client, 'https://v.example/a');
    expect(requestsTo(fetchHTTP, '/v/frames')[0].timeoutMs).toBe(1000);
  });

  it('falls back to 5 minutes for an invalid HMA_VIDEO_TIMEOUT_MS', async () => {
    vi.stubEnv('HMA_VIDEO_TIMEOUT_MS', 'soon');
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    try {
      const { client, fetchHTTP } = fakeHma({ '/v/frames': ok(BODY) });
      await selectVideoFrames(client, 'https://v.example/a');
      expect(requestsTo(fetchHTTP, '/v/frames')[0].timeoutMs).toBe(330_000);
    } finally {
      consoleError.mockRestore();
    }
  });

  it('returns no frames for a video of only junk', async () => {
    const { client } = fakeHma({
      '/v/frames': ok({ frames: [], report: { no_usable_frames: true } }),
    });
    expect(await selectVideoFrames(client, 'https://v.example/a')).toEqual([]);
  });

  it("throws an HmaRequestError with HMA's reason and the status", async () => {
    const { client } = fakeHma({
      '/v/frames': fail(400, { message: 'The file is not a readable video' }),
    });
    const error = await selectVideoFrames(client, 'https://v.example/a').catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HmaRequestError);
    expect(error).toMatchObject({
      status: 400,
      message: 'The file is not a readable video: status=400',
    });
  });

  it('throws an HmaRequestError when HMA fails without a reason', async () => {
    const { client } = fakeHma({ '/v/frames': fail(503) });
    await expect(
      selectVideoFrames(client, 'https://v.example/a'),
    ).rejects.toMatchObject({
      status: 503,
      message: 'Failed to select video frames: status=503',
    });
  });

  it.each([
    ['no frame list', {}],
    ['a frame without an embedding', { frames: [{ index: 0, seconds: 0 }] }],
    [
      'a frame with a short embedding',
      { frames: [{ index: 0, seconds: 0, clip_float: 'ab' }] },
    ],
    [
      'a frame without a position',
      { frames: [{ index: 0, clip_float: FRAME_HASHES[0] }] },
    ],
  ])('throws on %s', async (_name, body) => {
    const { client } = fakeHma({ '/v/frames': ok(body) });
    await expect(
      selectVideoFrames(client, 'https://v.example/a'),
    ).rejects.toThrow(/HMA returned/);
  });
});

describe('findVideoMatches', () => {
  // Bank items 1 and 2 are frames of video "v1" in bank A, 3 is an image in
  // bank B, and 4 has been deleted.
  const CONTENT: Record<string, Res> = {
    '/c/bank/COOP_ORG1_A/content/1': ok({
      id: 1,
      metadata: { content_id: 'v1', json: { frame_index: 0, seconds: 0 } },
    }),
    '/c/bank/COOP_ORG1_A/content/2': ok({
      id: 2,
      metadata: { content_id: 'v1', json: { frame_index: 9, seconds: 3 } },
    }),
    '/c/bank/COOP_ORG1_B/content/3': ok({ id: 3 }),
    '/c/bank/COOP_ORG1_A/content/4': fail(404),
  };

  it('ranks what the frames matched, reading each matched item once', async () => {
    const { client, fetchHTTP } = fakeHma(CONTENT, {
      [FRAME_HASHES[0]]: {
        COOP_ORG1_A: [
          { bank_content_id: 1, distance: '0.02' },
          { bank_content_id: 2, distance: '0.06' },
        ],
      },
      [FRAME_HASHES[1]]: {
        COOP_ORG1_A: [{ bank_content_id: 2, distance: '0.04' }],
        COOP_ORG1_B: [{ bank_content_id: 3, distance: '0.05' }],
      },
    });
    const matches = await findVideoMatches(client, BANKS, FRAMES);
    expect(matches).toHaveLength(2);
    expect(matches[0]).toMatchObject({
      bank: 'COOP_ORG1_A',
      item: { type: 'video', contentId: 'v1' },
      frames: [
        { querySeconds: 0, bankedSeconds: 0, distance: 0.02 },
        { querySeconds: 1, bankedSeconds: 3, distance: 0.04 },
      ],
      closestDistance: 0.02,
    });
    expect(matches[0].score).toBe(1); // 0.8 + 0.6, capped
    expect(matches[1]).toMatchObject({
      bank: 'COOP_ORG1_B',
      item: { type: 'image', bankContentId: 3 },
      frames: [{ querySeconds: 1, distance: 0.05 }],
    });
    expect(matches[1].score).toBeCloseTo(0.5);
    expect(requestsTo(fetchHTTP, '/content/')).toHaveLength(3);
    expect(requestsTo(fetchHTTP, '/content/').map((r) => r.timeoutMs)).toEqual([
      30_000, 30_000, 30_000,
    ]);
  });

  it('looks up every frame as clip_float in the given banks only', async () => {
    const { client, lookupContent } = fakeHma({});
    await findVideoMatches(client, BANKS, FRAMES);
    expect(lookupContent.mock.calls.map(([options]) => options)).toEqual(
      FRAME_HASHES.map((signal) => ({
        signal,
        signalType: 'clip_float',
        hmaBankIds: BANKS,
      })),
    );
  });

  it('ignores matches beyond 0.10 without reading their items', async () => {
    const { client, fetchHTTP } = fakeHma(CONTENT, {
      [FRAME_HASHES[0]]: {
        COOP_ORG1_A: [
          { bank_content_id: 1, distance: '0.25' },
          { bank_content_id: 2, distance: 'n/a' },
        ],
      },
    });
    expect(await findVideoMatches(client, BANKS, FRAMES)).toEqual([]);
    expect(fetchHTTP).not.toHaveBeenCalled();
  });

  it('ignores matches in banks it did not ask for', async () => {
    const { client } = fakeHma(CONTENT, {
      [FRAME_HASHES[0]]: {
        COOP_OTHER_ORG: [{ bank_content_id: 1, distance: '0.01' }],
      },
    });
    expect(await findVideoMatches(client, BANKS, FRAMES)).toEqual([]);
  });

  it('skips an item deleted from its bank since it was indexed', async () => {
    const { client } = fakeHma(CONTENT, {
      [FRAME_HASHES[0]]: {
        COOP_ORG1_A: [{ bank_content_id: 4, distance: '0.01' }],
      },
    });
    expect(await findVideoMatches(client, BANKS, FRAMES)).toEqual([]);
  });

  it('throws when an item cannot be read', async () => {
    const { client } = fakeHma(
      { '/c/bank/COOP_ORG1_A/content/1': fail(500) },
      {
        [FRAME_HASHES[0]]: {
          COOP_ORG1_A: [{ bank_content_id: 1, distance: '0.01' }],
        },
      },
    );
    await expect(findVideoMatches(client, BANKS, FRAMES)).rejects.toThrow(
      'Failed to read bank content: status=500',
    );
  });

  it('does nothing without banks or frames', async () => {
    const { client, fetchHTTP, lookupContent } = fakeHma({});
    expect(await findVideoMatches(client, [], FRAMES)).toEqual([]);
    expect(await findVideoMatches(client, BANKS, [])).toEqual([]);
    expect(fetchHTTP).not.toHaveBeenCalled();
    expect(lookupContent).not.toHaveBeenCalled();
  });

  it('keeps at most 8 lookups in flight', async () => {
    let inFlight = 0;
    let mostInFlight = 0;
    const client: HmaVideoClient = {
      ...fakeHma({}).client,
      lookupContent: async () => {
        inFlight += 1;
        mostInFlight = Math.max(mostInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 1));
        inFlight -= 1;
        return {};
      },
    };
    const frames = Array.from({ length: 30 }, (_, i) => ({
      ...FRAMES[0],
      index: i,
    }));
    await findVideoMatches(client, BANKS, frames);
    expect(mostInFlight).toBe(8);
  });
});

describe('cachedBankItemReader', () => {
  const ROUTES = {
    '/c/bank/A/content/1': ok({
      id: 1,
      metadata: { content_id: 'v1', json: { frame_index: 0, seconds: 2 } },
    }),
    '/c/bank/A/content/2': fail(404),
    '/c/bank/A/content/3': fail(500),
  };

  async function withReader(
    test: (
      read: ReturnType<typeof cachedBankItemReader>,
      fetchHTTP: Mock,
    ) => Promise<void>,
  ) {
    const { client, fetchHTTP } = fakeHma(ROUTES);
    const read = cachedBankItemReader(client);
    try {
      await test(read, fetchHTTP);
    } finally {
      await read.close();
    }
  }

  it('reads an item from HMA once, then from the cache', async () =>
    withReader(async (read, fetchHTTP) => {
      const first = await read('A', 1);
      expect(first).toEqual({
        item: { type: 'video', contentId: 'v1' },
        seconds: 2,
      });
      expect(await read('A', 1)).toEqual(first);
      expect(fetchHTTP).toHaveBeenCalledTimes(1);
    }));

  it('reads overlapping requests for one item once', async () =>
    withReader(async (read, fetchHTTP) => {
      await Promise.all([read('A', 1), read('A', 1), read('A', 1)]);
      expect(fetchHTTP).toHaveBeenCalledTimes(1);
    }));

  it('does not cache a deleted item', async () =>
    withReader(async (read, fetchHTTP) => {
      expect(await read('A', 2)).toBeUndefined();
      expect(await read('A', 2)).toBeUndefined();
      expect(fetchHTTP).toHaveBeenCalledTimes(2);
    }));

  it('does not cache a failed read', async () =>
    withReader(async (read, fetchHTTP) => {
      await expect(read('A', 3)).rejects.toThrow(HmaRequestError);
      await expect(read('A', 3)).rejects.toThrow(HmaRequestError);
      expect(fetchHTTP).toHaveBeenCalledTimes(2);
    }));
});

describe('addVideoToBank', () => {
  const VIDEO = new Blob(['video bytes'], { type: 'video/mp4' });
  const BANKED = {
    content_id: 'sha',
    items: [
      { id: 7, index: 0, seconds: 0.5 },
      { id: 8, index: 30, seconds: 3 },
    ],
    report: { kept: 2 },
  };

  it('uploads the video to /v/bank and returns its banked frames', async () => {
    const { client, fetchHTTP } = fakeHma({
      '/v/bank/COOP_ORG1_A': ok(BANKED),
    });
    expect(
      await addVideoToBank(client, 'COOP_ORG1_A', VIDEO, 'clip one.mp4'),
    ).toEqual({ contentId: 'sha', items: BANKED.items });

    const [request] = fetchHTTP.mock.calls.map(
      (c) =>
        c[0] as {
          url: string;
          method: string;
          body: FormData;
          timeoutMs?: number;
        },
    );
    expect(request.method).toBe('post');
    expect(new URL(request.url).searchParams.get('file_name')).toBe(
      'clip one.mp4',
    );
    expect(request.timeoutMs).toBe(330_000);
    const uploaded = request.body.get('video') as File;
    expect(uploaded.name).toBe('clip one.mp4');
    expect(await uploaded.text()).toBe('video bytes');
  });

  it('sends no file name when none is given', async () => {
    const { client, fetchHTTP } = fakeHma({
      '/v/bank/COOP_ORG1_A': ok(BANKED),
    });
    await addVideoToBank(client, 'COOP_ORG1_A', VIDEO);
    const [request] = requestsTo(fetchHTTP, '/v/bank/');
    expect(new URL(request.url).search).toBe('');
  });

  it("throws an HmaRequestError with HMA's reason when HMA refuses the video", async () => {
    const { client } = fakeHma({
      '/v/bank/COOP_ORG1_A': fail(422, { message: 'no usable frames' }),
    });
    await expect(
      addVideoToBank(client, 'COOP_ORG1_A', VIDEO),
    ).rejects.toMatchObject({
      name: 'HmaRequestError',
      status: 422,
      message: 'no usable frames: status=422',
    });
  });

  it('throws on a malformed answer', async () => {
    const { client } = fakeHma({ '/v/bank/COOP_ORG1_A': ok({ items: [] }) });
    await expect(addVideoToBank(client, 'COOP_ORG1_A', VIDEO)).rejects.toThrow(
      'malformed',
    );
  });
});

describe('the limit on videos sent to HMA at once', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** A fake HMA that answers after a moment, recording the most requests it held at once. */
  function slowHma() {
    let inFlight = 0;
    let mostInFlight = 0;
    const fetchHTTP = vi.fn(async (req: { url: string }) => {
      inFlight += 1;
      mostInFlight = Math.max(mostInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return req.url.includes('/v/bank/')
        ? ok({ content_id: 'sha', items: [] })
        : ok({ frames: [] });
    });
    const client: HmaVideoClient = {
      fetchHTTP: fetchHTTP as never,
      hmaServiceUrl: HMA_URL,
      lookupContent: async () => ({}),
      bankItem: async () => undefined,
    };
    return { client, fetchHTTP, mostInFlight: () => mostInFlight };
  }

  it('sends at most 2 videos at once by default, and the rest in turn', async () => {
    const hma = slowHma();
    await Promise.all(
      Array.from({ length: 6 }, async (_, i) =>
        selectVideoFrames(hma.client, `https://v.example/${i}`),
      ),
    );
    expect(hma.fetchHTTP).toHaveBeenCalledTimes(6);
    expect(hma.mostInFlight()).toBe(2);
  });

  it('takes the limit from HMA_VIDEO_CONCURRENCY', async () => {
    vi.stubEnv('HMA_VIDEO_CONCURRENCY', '3');
    const hma = slowHma();
    await Promise.all(
      Array.from({ length: 6 }, async (_, i) =>
        selectVideoFrames(hma.client, `https://v.example/${i}`),
      ),
    );
    expect(hma.mostInFlight()).toBe(3);
  });

  it('counts banking videos in the same limit', async () => {
    const hma = slowHma();
    const video = new Blob(['v']);
    await Promise.all([
      selectVideoFrames(hma.client, 'https://v.example/a'),
      addVideoToBank(hma.client, 'COOP_ORG1_A', video),
      addVideoToBank(hma.client, 'COOP_ORG1_A', video),
      selectVideoFrames(hma.client, 'https://v.example/b'),
    ]);
    expect(hma.mostInFlight()).toBe(2);
  });
});
