import { getScalarType, ScalarTypes } from '@roostorg/coop-types';
import _ from 'lodash';

import { type Dependencies } from '../../iocContainer/index.js';
import {
  HmaRequestError,
  isClipEmbedding,
} from '../../services/hmaService/index.js';
import { type ItemType } from '../../services/moderationConfigService/index.js';
import { withRetries } from '../../utils/misc.js';

type HashService = Pick<
  Dependencies['HMAHashBankService'],
  | 'listBanks'
  | 'hashContentFromUrl'
  | 'hashContentPrivatelyFromUrl'
  | 'checkImageMatchWithDetails'
  | 'isClipEnabled'
  | 'isPrivacyEnabled'
>;

type ImageValue = string | { url: string; [key: string]: unknown };

/**
 * Computes HMA hashes for every Image- (or Media-) typed field in the item's schema
 * (singular or array, whatever the field is named) and writes them back onto
 * `data`, in the same shape the field already had, so that signals like
 * IMAGE_SIMILARITY_MATCH can read `hashes` and `matchedBanks` from the values.
 *
 * When HMA also returns a CLIP embedding (`clip_float`) and the deployment has
 * CLIP enabled, it is stored under `embeddings` instead. It is kept out of
 * `hashes` on purpose: everything in `hashes` is forwarded to NCMEC as a file
 * hash. It is dropped whenever CLIP is not enabled, so it can never end up in
 * `hashes` or in storage by accident.
 *
 * When the org has a private bank and private hashing is enabled, HMA also
 * computes the image's CLIP embedding after blacking out its faces, tattoos and
 * text, stored as `privateEmbeddings`. Private banks hold embeddings of
 * redacted images, so only that embedding is compared with them; their PDQ
 * hashes are of the original images, so `hashes` is checked against every bank.
 *
 * NB: This mutates `data`.
 */
export async function addHashesToImageFields({
  itemType,
  data,
  orgId,
  HMAHashBankService,
}: {
  itemType: Pick<ItemType, 'schema'>;
  data: { [key: string]: unknown };
  orgId: string;
  HMAHashBankService: HashService;
}) {
  // Only HMA may set embeddings, so drop any the client sent up front.
  removeClientEmbeddings(itemType, data);

  const imageFields = itemType.schema.filter(
    (field) =>
      isHashableScalarType(getScalarType(field)) &&
      hasImageValues(field.type, data[field.name]),
  );
  if (imageFields.length === 0) {
    return;
  }

  try {
    // Get all hash banks for this org once. Banks only add `matchedBanks`
    // metadata, so failing to list them must not stop us hashing the images.
    const allBanks = await HMAHashBankService.listBanks(orgId).catch(() => []);
    const allBankNames = allBanks.map((bank) => bank.hma_name);
    const hashPrivately =
      allBanks.some((bank) => bank.is_private) &&
      HMAHashBankService.isPrivacyEnabled();
    const clipEnabled = HMAHashBankService.isClipEnabled();

    const hashImage = async (image: ImageValue) => {
      // MEDIA fields can also hold video/audio, which we return unchanged.
      // A null mediaType means the kind couldn't be inferred from the URL's
      // extension, so we hash it and let HMA detect the content type.
      if (
        typeof image === 'object' &&
        'mediaType' in image &&
        image.mediaType != null &&
        image.mediaType !== ScalarTypes.IMAGE
      ) {
        return image;
      }
      const url = typeof image === 'string' ? image : image.url;
      // Preserve any fields the coercion step already populated on the media
      // object, rather than rebuilding a fresh object that drops them.
      const coercedFields = typeof image === 'string' ? {} : image;
      if (typeof url !== 'string' || !url) {
        return null;
      }

      const [hmaHashes, privateHmaHashes] = await Promise.all([
        hashWithRetries(RETRIES, async () =>
          HMAHashBankService.hashContentFromUrl(url),
        ),
        hashPrivately
          ? hashWithRetries(PRIVATE_RETRIES, async () =>
              HMAHashBankService.hashContentPrivatelyFromUrl(url),
            )
          : undefined,
      ]);
      // Each kind is kept on its own: a failed plain hash must not discard the
      // private embedding, which private banks still need.
      const { hashes, embeddings } = splitHashes(hmaHashes ?? {}, clipEnabled);
      // Private hashing requires CLIP, so no clipEnabled check is needed here.
      const privateClip = privateHmaHashes?.clip_float;
      const privateEmbeddings = isClipEmbedding(privateClip)
        ? { clip_float: privateClip }
        : undefined;

      // Matching is best-effort: signals re-check the hashes against banks
      // themselves, so a failed lookup must not discard the hashes we have.
      const matchedBankNames: string[] = [];
      try {
        // Nothing is looked up for an org without banks. The CLIP embedding is
        // not checked here: matchedBanks is shown to reviewers as an exact
        // hash match, so similar images must not appear in it. The CLIP
        // signal scores them instead.
        const lookups: Promise<{ matchedBanks: string[] }>[] =
          allBankNames.length > 0
            ? Object.entries(hashes).map(async ([signalType, hash]) =>
                HMAHashBankService.checkImageMatchWithDetails(
                  allBankNames,
                  signalType,
                  hash,
                ),
              )
            : [];
        if (lookups.length > 0) {
          const matchResults = await Promise.all(lookups);

          const allMatchedHmaBanks = new Set<string>();
          matchResults.forEach((result) => {
            result.matchedBanks.forEach((bank) => allMatchedHmaBanks.add(bank));
          });

          // Map HMA bank names to user-friendly names
          allMatchedHmaBanks.forEach((hmaName) => {
            const bank = allBanks.find((b) => b.hma_name === hmaName);
            if (bank) {
              matchedBankNames.push(bank.name);
            }
          });
        }
      } catch (e) {
        matchedBankNames.length = 0;
      }

      return {
        ...coercedFields,
        url,
        hashes,
        ...(embeddings ? { embeddings } : {}),
        ...(privateEmbeddings ? { privateEmbeddings } : {}),
        matchedBanks:
          matchedBankNames.length > 0 ? matchedBankNames : undefined,
      };
    };

    for (const field of imageFields) {
      const value = data[field.name];
      if (field.type === 'ARRAY') {
        data[field.name] = await Promise.all(
          (value as ImageValue[]).map(hashImage),
        );
      } else if (field.type === 'MAP') {
        const entries = Object.entries(value as Record<string, ImageValue>);
        const hashed = await Promise.all(
          entries.map(async ([key, it]) => [key, await hashImage(it)] as const),
        );
        data[field.name] = Object.fromEntries(hashed);
      } else {
        const hashed = await hashImage(value as ImageValue);
        if (hashed) {
          data[field.name] = hashed;
        }
      }
    }
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error('Failed to get HMA hashes for images:', error);
  }
}

// Set only from HMA's answers, never by the client.
const HMA_ONLY_FIELDS = ['embeddings', 'privateEmbeddings'];

const RETRIES = {
  maxRetries: 5,
  initialTimeMsBetweenRetries: 5,
  maxTimeMsBetweenRetries: 500,
  jitter: true,
};
// Each private embedding runs a segmentation model in HMA, so it is retried less,
// and not at all when HMA rejected the image (a 4xx cannot succeed later).
const PRIVATE_RETRIES = {
  ...RETRIES,
  maxRetries: 2,
  isRetryableError: (error: unknown) =>
    !(error instanceof HmaRequestError && error.status < 500),
};

/** HMA's hashes for an image, or undefined if every attempt failed. */
async function hashWithRetries(
  options: Parameters<typeof withRetries>[0],
  hash: () => Promise<Record<string, string>>,
): Promise<Record<string, string> | undefined> {
  try {
    const hashWithRetry = await withRetries(options, hash);
    return await hashWithRetry();
  } catch {
    return undefined;
  }
}

/**
 * Splits HMA's answer into the exact-match `hashes` and the CLIP `embeddings`,
 * which are kept only when the deployment has CLIP enabled.
 */
function splitHashes(hmaHashes: Record<string, string>, clipEnabled: boolean) {
  const { clip_float: clipFloat, ...hashes } = hmaHashes;
  const embeddings =
    clipEnabled && isClipEmbedding(clipFloat)
      ? { clip_float: clipFloat }
      : undefined;
  return { hashes, embeddings };
}

function isHashableScalarType(scalarType: string) {
  return scalarType === ScalarTypes.IMAGE || scalarType === ScalarTypes.MEDIA;
}

/** Whether a field's value holds at least one image to hash. */
function hasImageValues(fieldType: string, value: unknown) {
  if (value == null) {
    return false;
  }
  if (fieldType === 'ARRAY') {
    return Array.isArray(value) && value.length > 0;
  }
  if (fieldType === 'MAP') {
    return typeof value === 'object' && Object.keys(value).length > 0;
  }
  return true;
}

/**
 * Drops client-supplied `embeddings` and `privateEmbeddings` from the image
 * values of `data`. For items that are not hashed (a report's thread and
 * additional items), this is the only thing standing between a client and a
 * forged CLIP embedding.
 *
 * NB: This mutates `data`.
 */
export function removeClientEmbeddings(
  itemType: Pick<ItemType, 'schema'>,
  data: { [key: string]: unknown },
) {
  const strip = (value: unknown) =>
    typeof value === 'object' && value !== null
      ? _.omit(value, HMA_ONLY_FIELDS)
      : value;
  for (const field of itemType.schema) {
    const value = data[field.name];
    if (
      !isHashableScalarType(getScalarType(field)) ||
      !hasImageValues(field.type, value)
    ) {
      continue;
    }
    data[field.name] =
      field.type === 'ARRAY'
        ? (value as unknown[]).map(strip)
        : field.type === 'MAP'
          ? _.mapValues(value as Record<string, unknown>, strip)
          : strip(value);
  }
}
