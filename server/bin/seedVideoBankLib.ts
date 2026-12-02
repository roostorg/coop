/* eslint-disable no-console */
// The directory comes from the operator running this CLI, so the paths below
// are expected to be non-literal.
/* eslint-disable security/detect-non-literal-fs-filename */
/** Logic of `bin/seed-video-bank.ts`, split out to test without the IoC container. */
import { openAsBlob } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';

import { type HmaService } from '../services/hmaService/index.js';

// The extensions Coop recognizes as video (see fieldTypeHandlers.ts).
const VIDEO_TYPES: Readonly<Record<string, string>> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/x-m4v',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.flv': 'video/x-flv',
};

export type SeedVideoResult = {
  added: string[];
  failed: { file: string; error: string }[];
};

/** The video files directly inside `dir`, in name order. */
export async function listVideoFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter(
      (entry) =>
        entry.isFile() && path.extname(entry.name).toLowerCase() in VIDEO_TYPES,
    )
    .map((entry) => entry.name)
    .sort();
}

/** Adds every video in `dir` to a bank; a failed video does not stop the rest. */
export async function seedVideoBank(args: {
  hmaService: Pick<HmaService, 'getBank' | 'isClipEnabled' | 'addVideoToBank'>;
  orgId: string;
  bankName: string;
  dir: string;
  dryRun: boolean;
  log?: (line: string) => void;
}): Promise<SeedVideoResult> {
  const { hmaService, orgId, bankName, dir, dryRun, log = console.log } = args;

  const bank = await hmaService.getBank(orgId, bankName);
  if (!bank) {
    throw new Error(`No bank named "${bankName}" found for org ${orgId}.`);
  }
  if (!hmaService.isClipEnabled()) {
    throw new Error(
      'HMA_CLIP_ENABLED is not set. Videos can only be banked with the CLIP ' +
        'image of HMA; see docs/integrations/hma-clip.md.',
    );
  }

  const files = await listVideoFiles(dir);
  if (files.length === 0) {
    throw new Error(
      `No video files (${Object.keys(VIDEO_TYPES).join(', ')}) found in ${dir}.`,
    );
  }
  log(`Bank "${bank.name}" (${bank.hma_name})`);

  const result: SeedVideoResult = { added: [], failed: [] };
  // One at a time, since frame selection is slow. HMA enforces the size limit.
  for (const name of files) {
    if (dryRun) {
      log(`  ${name}  would add`);
      continue;
    }
    try {
      const video = await openAsBlob(path.join(dir, name), {
        type: VIDEO_TYPES[path.extname(name).toLowerCase()],
      });
      const banked = await hmaService.addVideoToBank(
        bank.hma_name,
        video,
        name,
      );
      result.added.push(name);
      log(
        `  ${name}  added (${banked.items.length} frames, ` +
          `content id ${banked.contentId.slice(0, 12)}...)`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result.failed.push({ file: name, error: message });
      log(`  ${name}  FAILED (${message})`);
    }
  }
  return result;
}
