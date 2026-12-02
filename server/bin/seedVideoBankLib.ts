/** Logic of `bin/seed-video-bank.ts`, split out to test without the IoC container. */
import { openAsBlob } from 'node:fs';
import path from 'node:path';

import { type HmaService } from '../services/hmaService/index.js';
import { mediaKindFromExtension } from '../services/itemProcessingService/index.js';
import { listFiles, seedBankFromDir, type SeedResult } from './seedBankLib.js';

const isVideoFile = (name: string) =>
  mediaKindFromExtension(path.extname(name).slice(1)) === 'VIDEO';

/** The video files directly inside `dir`, in name order. */
export async function listVideoFiles(dir: string): Promise<string[]> {
  return listFiles(dir, isVideoFile);
}

/** Adds every video in `dir` to a bank; a failed video does not stop the rest. */
export async function seedVideoBank(args: {
  hmaService: Pick<HmaService, 'getBank' | 'isClipEnabled' | 'addVideoToBank'>;
  orgId: string;
  bankName: string;
  dir: string;
  dryRun: boolean;
  log?: (line: string) => void;
}): Promise<SeedResult> {
  const { hmaService } = args;
  return seedBankFromDir({
    ...args,
    isWanted: isVideoFile,
    noFilesMessage: 'No video files (such as .mp4, .mov or .webm)',
    checkBank: () => {
      if (!hmaService.isClipEnabled()) {
        throw new Error(
          'HMA_CLIP_ENABLED is not set. Videos can only be banked with the CLIP ' +
            'image of HMA; see docs/integrations/hma-clip.md.',
        );
      }
    },
    // HMA enforces the size limit; the file is streamed, not read into memory.
    addFile: async (bank, filePath, name) => {
      const banked = await hmaService.addVideoToBank(
        bank.hma_name,
        await openAsBlob(filePath),
        name,
      );
      return `${banked.items.length} frames, content id ${banked.contentId.slice(0, 12)}...`;
    },
  });
}
