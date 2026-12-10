import { makeSignalPermanentError } from '../../../utils/errors.js';
import type { HashBank } from '../../hmaService/dbTypes.js';
import type { HmaService } from '../../hmaService/index.js';
import type { ImageValue } from './SignalBase.js';

/** Appended to the description of each signal that checks hash banks. */
export const PRIVATE_BANKS_NOTE =
  ' Private banks are compared with a copy of the image in which faces, ' +
  'tattoos and text were blacked out.';

const noPrivateHashes = () =>
  makeSignalPermanentError('This image has no private hashes', {
    detail:
      'Private banks are only compared with hashes of a redacted copy of the ' +
      'image. Those are made only while private hashing is enabled ' +
      '(HMA_PRIVACY_ENABLED) and the organization has a private bank.',
    shouldErrorSpan: false,
  });

/**
 * Splits the selected banks into plain and private, each paired with the
 * image's hashes of the same kind. Throws if a selected kind has no hashes,
 * since an unchecked bank is neither a match nor a non-match.
 */
export function pairBanksWithHashes<T>(
  banks: readonly HashBank[],
  plainHashes: T | undefined,
  privateHashes: T | undefined,
  noPlainHashes: () => Error,
): { hmaNames: string[]; hashes: T }[] {
  const namesOf = (isPrivate: boolean) =>
    banks
      .filter((bank) => bank.is_private === isPrivate)
      .map((bank) => bank.hma_name);
  return [
    { hmaNames: namesOf(false), hashes: plainHashes, missing: noPlainHashes },
    {
      hmaNames: namesOf(true),
      hashes: privateHashes,
      missing: noPrivateHashes,
    },
  ]
    .filter(({ hmaNames }) => hmaNames.length > 0)
    .map(({ hmaNames, hashes, missing }) => {
      if (hashes === undefined) {
        throw missing();
      }
      return { hmaNames, hashes };
    });
}

const nonEmpty = (hashes: ImageValue['hashes']) =>
  hashes && Object.keys(hashes).length > 0 ? hashes : undefined;

/** HMA names of the selected banks the image matches by any of its hashes. */
export async function findMatchedBanks(
  hmaService: Pick<HmaService, 'checkImageMatchWithDetails'>,
  banks: readonly HashBank[],
  image: ImageValue,
): Promise<Set<string>> {
  const groups = pairBanksWithHashes(
    banks,
    nonEmpty(image.hashes),
    nonEmpty(image.privateHashes),
    () => new Error('No hashes found in image value'),
  );
  const results = await Promise.all(
    groups.flatMap(({ hmaNames, hashes }) =>
      Object.entries(hashes).map(async ([signalType, hash]) =>
        hmaService.checkImageMatchWithDetails(hmaNames, signalType, hash),
      ),
    ),
  );
  return new Set(results.flatMap((result) => result.matchedBanks));
}
