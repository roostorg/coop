#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Adds the videos in a directory to an existing bank, for VIDEO_CLIP_MATCH.
 * Needs HMA with CLIP. Running it twice adds the videos twice.
 *
 * Usage:
 *   pnpm run seed-video-bank \
 *     --org "<orgId>" \
 *     --bank "<bank name>" \
 *     --dir "<directory of videos>" \
 *     [--dry-run]
 */
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';

import getBottle from '../iocContainer/index.js';
import { seedVideoBank } from './seedVideoBankLib.js';

const argv = await yargs(hideBin(process.argv))
  .strict()
  .options({
    org: { type: 'string', demandOption: true, description: 'Organization ID' },
    bank: { type: 'string', demandOption: true, description: 'Bank name' },
    dir: {
      type: 'string',
      demandOption: true,
      description: 'Directory of video files to add',
    },
    'dry-run': {
      type: 'boolean',
      default: false,
      description: 'List the videos without adding them',
    },
  })
  .help()
  .parse();

async function main() {
  const { container } = await getBottle();
  try {
    const result = await seedVideoBank({
      hmaService: container.HMAHashBankService,
      orgId: argv.org,
      bankName: argv.bank,
      dir: argv.dir,
      dryRun: argv['dry-run'],
    });
    console.log(
      `${result.added.length} added, ${result.failed.length} failed` +
        (argv['dry-run'] ? ' (dry run, nothing was added)' : ''),
    );
    process.exit(result.failed.length > 0 ? 1 : 0);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}

await main();
