/* eslint-disable no-console */
// The directory comes from the operator running this CLI, so the paths below
// are expected to be non-literal.
/* eslint-disable security/detect-non-literal-fs-filename */
/**
 * Helpers for `bin/seed-clip-bank.ts`. Split out so the logic can be tested
 * without the IoC container; not intended for general reuse.
 */
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { type HmaService } from '../services/hmaService/index.js';
import { listFiles, seedBankFromDir, type SeedResult } from './seedBankLib.js';

/** Larger files are skipped, so one stray file cannot exhaust memory. */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

const isImageFile = (name: string) =>
  path.extname(name).toLowerCase() in IMAGE_TYPES;

export type { SeedResult };

/** The image files directly inside `dir`, in name order. */
export async function listImageFiles(dir: string): Promise<string[]> {
  return listFiles(dir, isImageFile);
}

/**
 * Adds every image in `dir` to a hash bank. HMA hashes each image with every
 * signal type it has enabled, so with CLIP enabled the bank gets CLIP
 * embeddings too. Throws if the bank does not exist; a failure on one image is
 * recorded and the rest still run.
 */
export async function seedClipBank(args: {
  hmaService: Pick<
    HmaService,
    'getBank' | 'isClipEnabled' | 'addContentToBank'
  >;
  orgId: string;
  bankName: string;
  dir: string;
  dryRun: boolean;
  log?: (line: string) => void;
}): Promise<SeedResult> {
  const { hmaService, log = console.log } = args;
  return seedBankFromDir({
    ...args,
    log,
    isWanted: isImageFile,
    noFilesMessage: 'No image files (jpg, png, gif, webp)',
    checkBank: () => {
      if (!hmaService.isClipEnabled()) {
        log(
          'Note: HMA_CLIP_ENABLED is not set, so CLIP matching is off for this deployment.',
        );
      }
    },
    // CLIP hashing is slow, so the shared loop uploads one image at a time.
    addFile: async (bank, filePath, name) => {
      const { size } = await stat(filePath);
      if (size > MAX_IMAGE_BYTES) {
        throw new Error(
          `file is ${size} bytes, over the ${MAX_IMAGE_BYTES} byte limit`,
        );
      }
      const bytes = await readFile(filePath);
      const content = await hmaService.addContentToBank(bank.hma_name, {
        file: new File([bytes], name, {
          type: IMAGE_TYPES[path.extname(name).toLowerCase()],
        }),
        contentType: 'photo',
        metadata: {
          content_id: createHash('sha256').update(bytes).digest('hex'),
          json: { file_name: name },
        },
      });
      return `HMA content id ${content.id}`;
    },
  });
}
