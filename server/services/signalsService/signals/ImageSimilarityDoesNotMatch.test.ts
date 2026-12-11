import { type ScalarTypes } from '@roostorg/coop-types';
import { vi } from 'vitest';

import { jsonParse, type JsonOf } from '../../../utils/encoding.js';
import { type HmaService } from '../../hmaService/index.js';
import ImageSimilarityDoesNotMatch from './ImageSimilarityDoesNotMatch.js';
import { type SignalInput } from './SignalBase.js';

type MatchSignalInput = SignalInput<ScalarTypes['IMAGE'], true>;
type MatchedValuePayload = { checkedBanks: string[]; matchedBanks: string[] };

function makeSignal(
  checkImageMatchWithDetails: HmaService['checkImageMatchWithDetails'],
) {
  return new ImageSimilarityDoesNotMatch({
    checkImageMatchWithDetails,
  } as unknown as HmaService);
}

const mockBanks = [
  {
    id: 1,
    name: 'Blocked Bank',
    hma_name: 'ORG_BLOCKED_BANK',
    description: null,
    enabled_ratio: 1,
    org_id: 'org-1',
    is_private: false,
    created_at: new Date(),
    updated_at: new Date(),
  },
];

describe('ImageSimilarityDoesNotMatchSignal', () => {
  it('throws when no banks are provided', async () => {
    const signal = makeSignal(vi.fn());

    await expect(
      signal.run({
        value: {
          type: 'IMAGE',
          value: { url: 'https://example.com/img.png', hashes: { pdq: 'abc' } },
        },
        matchingValues: [],
        orgId: 'org-1',
        actionPenalties: undefined,
      } as unknown as MatchSignalInput),
    ).rejects.toThrow('No banks provided for matching');
  });

  it('throws when image has no hashes', async () => {
    const signal = makeSignal(vi.fn());

    await expect(
      signal.run({
        value: { type: 'IMAGE', value: { url: 'https://example.com/img.png' } },
        matchingValues: mockBanks,
        orgId: 'org-1',
        actionPenalties: undefined,
      } as unknown as MatchSignalInput),
    ).rejects.toThrow('No hashes found in image value');
  });

  it('errors, rather than reporting no match, when a private bank is selected and the image has no private hashes', async () => {
    const checkImageMatchWithDetails = vi.fn();
    const signal = makeSignal(checkImageMatchWithDetails);

    await expect(
      signal.run({
        value: {
          type: 'IMAGE',
          value: { url: 'https://example.com/img.png', hashes: { pdq: 'abc' } },
        },
        matchingValues: [
          ...mockBanks,
          { ...mockBanks[0], hma_name: 'ORG_PRIVATE', is_private: true },
        ],
        orgId: 'org-1',
        actionPenalties: undefined,
      } as unknown as MatchSignalInput),
    ).rejects.toMatchObject({ title: 'This image has no private hashes' });
    expect(checkImageMatchWithDetails).not.toHaveBeenCalled();
  });

  it('returns score true (does not match) when no bank matches', async () => {
    const signal = makeSignal(
      vi.fn().mockResolvedValue({
        matched: false,
        matchedBanks: [],
      }),
    );

    const result = await signal.run({
      value: {
        type: 'IMAGE',
        value: {
          url: 'https://example.com/img.png',
          hashes: { pdq: 'abc123' },
        },
      },
      matchingValues: mockBanks,
      orgId: 'org-1',
      actionPenalties: undefined,
    } as unknown as MatchSignalInput);

    expect(result.score).toBe(true);
    expect(result.matchedValue).toBeDefined();
    const parsed = jsonParse(
      result.matchedValue! as JsonOf<MatchedValuePayload>,
    );
    expect(parsed.checkedBanks).toEqual(['Blocked Bank']);
    expect(parsed.matchedBanks).toEqual([]);
  });

  it('returns score false (does match) when at least one bank matches', async () => {
    const signal = makeSignal(
      vi.fn().mockResolvedValue({
        matched: true,
        matchedBanks: ['ORG_BLOCKED_BANK'],
      }),
    );

    const result = await signal.run({
      value: {
        type: 'IMAGE',
        value: {
          url: 'https://example.com/img.png',
          hashes: { pdq: 'abc123' },
        },
      },
      matchingValues: mockBanks,
      orgId: 'org-1',
      actionPenalties: undefined,
    } as unknown as MatchSignalInput);

    expect(result.score).toBe(false);
    expect(result.matchedValue).toBeDefined();
    const parsed = jsonParse(
      result.matchedValue! as JsonOf<MatchedValuePayload>,
    );
    expect(parsed.checkedBanks).toEqual(['Blocked Bank']);
    expect(parsed.matchedBanks).toEqual(['Blocked Bank']);
  });
});
