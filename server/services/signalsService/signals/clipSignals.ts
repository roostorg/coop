/** Shared by the CLIP signals (IMAGE_CLIP_MATCH and VIDEO_CLIP_MATCH). */
import type { Dependencies } from '../../../iocContainer/index.js';
import { makeSignalPermanentError } from '../../../utils/errors.js';
import type { HashBank } from '../../hmaService/dbTypes.js';

type ClipHma = Pick<Dependencies['HMAHashBankService'], 'isClipEnabled'>;

/** CLIP signals are listed everywhere, but only work with HMA_CLIP_ENABLED. */
export function clipDisabledInfo(hmaService: ClipHma) {
  return hmaService.isClipEnabled()
    ? { disabled: false as const }
    : {
        disabled: true as const,
        disabledMessage:
          'CLIP is not enabled on this deployment. See the "HMA with CLIP" guide in the docs to turn it on.',
      };
}

/**
 * The rule's banks (already loaded by the execution service), or a permanent
 * error when there are none or CLIP is off: retrying cannot help, and both
 * are expected, so they do not mark the span as failed.
 */
export function clipBanksOrThrow(
  matchingValues: unknown,
  hmaService: ClipHma,
): HashBank[] {
  const banks = matchingValues as HashBank[];
  if (banks.length === 0) {
    throw makeSignalPermanentError('No hash banks were selected', {
      detail: 'This signal needs at least one hash bank to compare with.',
      shouldErrorSpan: false,
    });
  }
  if (!hmaService.isClipEnabled()) {
    throw makeSignalPermanentError('CLIP is not available', {
      detail: 'This deployment has not enabled CLIP (HMA_CLIP_ENABLED).',
      shouldErrorSpan: false,
    });
  }
  return banks;
}

/** A bank's display name, from its HMA name. */
export function bankDisplayName(banks: readonly HashBank[], hmaName: string) {
  return banks.find((bank) => bank.hma_name === hmaName)?.name ?? hmaName;
}
