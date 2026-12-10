import { vi } from 'vitest';

import type { HashBank } from '../../hmaService/dbTypes.js';
import { findMatchedBanks, pairBanksWithHashes } from './hashBankMatching.js';

function makeBank(hmaName: string, isPrivate: boolean): HashBank {
  return {
    id: 1,
    name: hmaName,
    hma_name: hmaName,
    description: null,
    enabled_ratio: 1,
    org_id: 'org-1',
    is_private: isPrivate,
    created_at: new Date(),
    updated_at: new Date(),
  };
}

const plainBank = makeBank('PLAIN', false);
const privateBank = makeBank('PRIVATE', true);
const noPlain = () => new Error('no plain hashes');

describe('pairBanksWithHashes', () => {
  it('pairs plain banks with plain hashes and private banks with private hashes', () => {
    expect(
      pairBanksWithHashes(
        [plainBank, privateBank],
        'plain',
        'private',
        noPlain,
      ),
    ).toEqual([
      { hmaNames: ['PLAIN'], hashes: 'plain' },
      { hmaNames: ['PRIVATE'], hashes: 'private' },
    ]);
  });

  it('leaves out a kind of bank that was not selected, even without its hashes', () => {
    expect(
      pairBanksWithHashes([plainBank], 'plain', undefined, noPlain),
    ).toEqual([{ hmaNames: ['PLAIN'], hashes: 'plain' }]);
    expect(
      pairBanksWithHashes([privateBank], undefined, 'private', noPlain),
    ).toEqual([{ hmaNames: ['PRIVATE'], hashes: 'private' }]);
  });

  it('is a permanent error when a private bank is selected and the image has no private hashes', () => {
    const error: unknown = (() => {
      try {
        return pairBanksWithHashes(
          [plainBank, privateBank],
          'plain',
          undefined,
          noPlain,
        );
      } catch (e) {
        return e;
      }
    })();
    expect(error).toMatchObject({
      name: 'SignalPermanentError',
      title: 'This image has no private hashes',
      shouldErrorSpan: false,
    });
  });

  it("throws the caller's error when a plain bank is selected and the image has no plain hashes", () => {
    expect(() =>
      pairBanksWithHashes(
        [plainBank, privateBank],
        undefined,
        'private',
        noPlain,
      ),
    ).toThrow('no plain hashes');
  });
});

describe('findMatchedBanks', () => {
  it('looks plain hashes up only in plain banks and private hashes only in private banks', async () => {
    const checkImageMatchWithDetails = vi
      .fn()
      .mockImplementation(async (hmaNames: string[], _type, hash: string) => ({
        matched: true,
        matchedBanks: hash === 'private-pdq' ? hmaNames : [],
      }));

    const matched = await findMatchedBanks(
      { checkImageMatchWithDetails },
      [plainBank, privateBank],
      {
        url: 'https://example.com/a.png',
        hashes: { pdq: 'plain-pdq' },
        privateHashes: { pdq: 'private-pdq' },
      },
    );

    expect(checkImageMatchWithDetails.mock.calls).toEqual([
      [['PLAIN'], 'pdq', 'plain-pdq'],
      [['PRIVATE'], 'pdq', 'private-pdq'],
    ]);
    expect(matched).toEqual(new Set(['PRIVATE']));
  });

  it('treats an empty hashes object as missing', async () => {
    await expect(
      findMatchedBanks({ checkImageMatchWithDetails: vi.fn() }, [privateBank], {
        url: 'https://example.com/a.png',
        hashes: { pdq: 'plain-pdq' },
        privateHashes: {},
      }),
    ).rejects.toMatchObject({ title: 'This image has no private hashes' });
  });
});
