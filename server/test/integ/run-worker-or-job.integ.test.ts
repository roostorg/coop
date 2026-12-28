/**
 * Runs the real `bin/run-worker-or-job` CLI from the `tsc` build, as it runs
 * in production, and checks that a graceful SIGTERM/SIGINT exits 0 without
 * logging an error.
 *
 * Run with: pnpm run test:integ
 * Requires: `pnpm run up && pnpm run db:update`
 */
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Queue } from 'bullmq';

import getBottle, { type Dependencies } from '../../iocContainer/index.js';
import { ITEM_SUBMISSION_QUEUE_NAME } from '../../queues/itemSubmissionQueue.js';
import { waitFor } from './wait.js';

const serverDir = fileURLToPath(new URL('../..', import.meta.url));

describe('run-worker-or-job CLI (integration)', () => {
  let deps: Dependencies | undefined;
  let queue: Queue | undefined;

  beforeAll(async () => {
    await promisify(execFile)(
      'node_modules/.bin/tsc',
      ['-p', 'tsconfig.build.json'],
      { cwd: serverDir },
    );
    const { container } = await getBottle();
    deps = container;
    queue = new Queue(ITEM_SUBMISSION_QUEUE_NAME, {
      connection: container.IORedis,
    });
  }, 180_000);

  afterAll(async () => {
    await queue?.close();
    await deps?.closeSharedResourcesForShutdown();
  });

  it.each(['SIGTERM', 'SIGINT'] as const)(
    'exits 0 without an error log when ItemProcessingWorker gets %s',
    async (signal) => {
      const q = queue!;
      const workersBefore = (await q.getWorkers()).length;
      const child = spawn(
        process.execPath,
        ['build/bin/run-worker-or-job.js', 'ItemProcessingWorker'],
        { cwd: serverDir, env: { ...process.env, NODE_NO_WARNINGS: '1' } },
      );
      let stderr = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        stderr += chunk;
      });
      const exited = once(child, 'exit') as Promise<[number | null]>;

      try {
        // The CLI installs its signal handlers before the worker connects to
        // the queue, so a registered BullMQ worker means it's ready.
        await waitFor('worker to start', async () => {
          if (child.exitCode !== null) {
            throw new Error(`CLI exited ${child.exitCode}: ${stderr}`);
          }
          return (await q.getWorkers()).length > workersBefore ? true : null;
        });
        child.kill(signal);
        const [code] = await exited;

        expect(stderr).not.toMatch(/"error"/);
        expect(code).toBe(0);
      } finally {
        child.kill('SIGKILL');
      }
    },
    60_000,
  );
});
