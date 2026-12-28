/* eslint-disable no-console */
// The directory comes from the operator running a CLI, so the paths below are
// expected to be non-literal.
/* eslint-disable security/detect-non-literal-fs-filename */
/** The shared loop of the seed-*-bank scripts: add each file in a directory to a bank. */
import { readdir } from 'node:fs/promises';
import path from 'node:path';

import {
  type HashBank,
  type HmaService,
} from '../services/hmaService/index.js';

export type SeedResult = {
  added: string[];
  failed: { file: string; error: string }[];
};

/** The files directly inside `dir` that `isWanted` accepts, in name order. */
export async function listFiles(
  dir: string,
  isWanted: (name: string) => boolean,
): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && isWanted(entry.name))
    .map((entry) => entry.name)
    .sort();
}

/**
 * Adds each wanted file in `dir` to a bank, one at a time; a failed file does
 * not stop the rest. Throws if the bank or the files are missing, or if
 * `checkBank` throws. `addFile` returns the detail logged for an added file.
 */
export async function seedBankFromDir(args: {
  hmaService: Pick<HmaService, 'getBank'>;
  orgId: string;
  bankName: string;
  dir: string;
  dryRun: boolean;
  log?: (line: string) => void;
  isWanted: (name: string) => boolean;
  noFilesMessage: string;
  checkBank?: (bank: HashBank) => void;
  addFile: (bank: HashBank, filePath: string, name: string) => Promise<string>;
}): Promise<SeedResult> {
  const { hmaService, orgId, bankName, dir, dryRun, log = console.log } = args;

  const bank = await hmaService.getBank(orgId, bankName);
  if (!bank) {
    throw new Error(`No bank named "${bankName}" found for org ${orgId}.`);
  }
  args.checkBank?.(bank);

  const files = await listFiles(dir, args.isWanted);
  if (files.length === 0) {
    throw new Error(`${args.noFilesMessage} found in ${dir}.`);
  }
  log(`Bank "${bank.name}" (${bank.hma_name})`);

  const result: SeedResult = { added: [], failed: [] };
  for (const name of files) {
    if (dryRun) {
      log(`  ${name}  would add`);
      continue;
    }
    try {
      const detail = await args.addFile(bank, path.join(dir, name), name);
      result.added.push(name);
      log(`  ${name}  added (${detail})`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result.failed.push({ file: name, error: message });
      log(`  ${name}  FAILED (${message})`);
    }
  }
  return result;
}
