/* eslint-disable security/detect-non-literal-fs-filename */
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { VideoRejectedError } from '../services/hmaService/index.js';
import { listVideoFiles, seedVideoBank } from './seedVideoBankLib.js';

type Service = Parameters<typeof seedVideoBank>[0]['hmaService'];

const BANK = { name: 'Known videos', hma_name: 'COOP_ORG1_KNOWN_VIDEOS' };

function makeService(overrides: Partial<Record<keyof Service, unknown>> = {}) {
  const addVideoToBank = vi.fn(async () => ({
    contentId: 'a'.repeat(64),
    items: [
      { id: 1, index: 0, seconds: 0.5 },
      { id: 2, index: 30, seconds: 3 },
    ],
  }));
  const service = {
    getBank: vi.fn(async () => BANK),
    isClipEnabled: vi.fn(() => true),
    addVideoToBank,
    ...overrides,
  } as unknown as Service;
  return { service, addVideoToBank };
}

async function makeDir(files: Record<string, string>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'seed-video-'));
  for (const [name, content] of Object.entries(files)) {
    await writeFile(path.join(dir, name), content);
  }
  return dir;
}

async function seed(service: Service, dir: string, dryRun = false) {
  const log = vi.fn();
  const result = await seedVideoBank({
    hmaService: service,
    orgId: 'org1',
    bankName: 'Known videos',
    dir,
    dryRun,
    log,
  });
  return { result, lines: log.mock.calls.map(([line]) => line as string) };
}

describe('listVideoFiles', () => {
  it('lists only video files, in name order', async () => {
    const dir = await makeDir({
      'b.MOV': 'x',
      'a.mp4': 'x',
      'notes.txt': 'x',
      'c.webm': 'x',
      'still.jpg': 'x',
    });
    expect(await listVideoFiles(dir)).toEqual(['a.mp4', 'b.MOV', 'c.webm']);
  });
});

describe('seedVideoBank', () => {
  it('uploads each video with its file name and reports its frames', async () => {
    const dir = await makeDir({ 'a.mp4': 'first', 'b.avi': 'second' });
    const { service, addVideoToBank } = makeService();

    const { result, lines } = await seed(service, dir);

    expect(result).toEqual({ added: ['a.mp4', 'b.avi'], failed: [] });
    expect(addVideoToBank).toHaveBeenCalledTimes(2);
    const [bankName, video, fileName] = addVideoToBank.mock
      .calls[0] as unknown as [string, Blob, string];
    expect(bankName).toBe('COOP_ORG1_KNOWN_VIDEOS');
    expect(fileName).toBe('a.mp4');
    expect(video.type).toBe('video/mp4');
    expect(await video.text()).toBe('first');
    expect(lines).toContain(
      '  a.mp4  added (2 frames, content id aaaaaaaaaaaa...)',
    );
  });

  it('records a refused video and carries on with the rest', async () => {
    const dir = await makeDir({ 'black.mp4': 'x', 'ok.mp4': 'y' });
    const { service } = makeService({
      addVideoToBank: vi
        .fn()
        .mockRejectedValueOnce(
          new VideoRejectedError(422, 'The video has no usable frames'),
        )
        .mockResolvedValueOnce({ contentId: 'b'.repeat(64), items: [] }),
    });

    const { result } = await seed(service, dir);

    expect(result.added).toEqual(['ok.mp4']);
    expect(result.failed).toEqual([
      { file: 'black.mp4', error: 'The video has no usable frames' },
    ]);
  });

  it('adds nothing in a dry run', async () => {
    const dir = await makeDir({ 'a.mp4': 'x' });
    const { service, addVideoToBank } = makeService();
    const { result, lines } = await seed(service, dir, true);
    expect(result).toEqual({ added: [], failed: [] });
    expect(addVideoToBank).not.toHaveBeenCalled();
    expect(lines).toContain('  a.mp4  would add');
  });

  it('stops when the bank does not exist', async () => {
    const dir = await makeDir({ 'a.mp4': 'x' });
    const { service } = makeService({ getBank: vi.fn(async () => null) });
    await expect(seed(service, dir)).rejects.toThrow('No bank named');
  });

  it('stops when CLIP is not enabled', async () => {
    const dir = await makeDir({ 'a.mp4': 'x' });
    const { service, addVideoToBank } = makeService({
      isClipEnabled: vi.fn(() => false),
    });
    await expect(seed(service, dir)).rejects.toThrow('HMA_CLIP_ENABLED');
    expect(addVideoToBank).not.toHaveBeenCalled();
  });

  it('stops when the directory has no videos', async () => {
    const dir = await makeDir({ 'a.jpg': 'x' });
    const { service } = makeService();
    await expect(seed(service, dir)).rejects.toThrow('No video files');
  });
});
