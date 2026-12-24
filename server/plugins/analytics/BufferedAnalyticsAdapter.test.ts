import { vi } from 'vitest';

import { BufferedAnalyticsAdapter } from './BufferedAnalyticsAdapter.js';
import { NoOpAnalyticsAdapter } from './examples/NoOpAnalyticsAdapter.js';
import type { AnalyticsEventInput } from './types.js';

const options = { flushIntervalMs: 1000, maxBatchRows: 4, maxBufferedRows: 6 };

function rows(count: number, from = 0): AnalyticsEventInput[] {
  return Array.from({ length: count }, (_, i) => ({ id: from + i }));
}

function setup(writeEvents?: NoOpAnalyticsAdapter['writeEvents']) {
  const inner = new NoOpAnalyticsAdapter();
  const write = vi.spyOn(inner, 'writeEvents');
  if (writeEvents) {
    write.mockImplementation(writeEvents);
  }
  const close = vi.spyOn(inner, 'close');
  const adapter = new BufferedAnalyticsAdapter(inner, options);
  const written = () =>
    write.mock.calls.map(([table, events]) => [table, events.length]);
  return { adapter, write, close, written };
}

describe('BufferedAnalyticsAdapter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('writes each table once per flush interval', async () => {
    const { adapter, written } = setup();

    await adapter.writeEvents('A', rows(1));
    await adapter.writeEvents('B', rows(1));
    await adapter.writeEvents('A', rows(2, 1));
    expect(written()).toEqual([]);

    await vi.advanceTimersByTimeAsync(1000);
    expect(written()).toEqual([
      ['A', 3],
      ['B', 1],
    ]);
  });

  it('writes a table as soon as it reaches maxBatchRows', async () => {
    const { adapter, written } = setup();

    await adapter.writeEvents('A', rows(3));
    await adapter.writeEvents('A', rows(1, 3));
    await vi.advanceTimersByTimeAsync(0);

    expect(written()).toEqual([['A', 4]]);
  });

  it('writes immediately for batchTimeout 0', async () => {
    const { adapter, written } = setup();

    await adapter.writeEvents('A', rows(1), { batchTimeout: 0 });

    expect(written()).toEqual([['A', 1]]);
  });

  it('makes writers wait for a flush once maxBufferedRows is reached', async () => {
    const { adapter, written } = setup();
    await adapter.writeEvents('A', rows(3));
    await adapter.writeEvents('B', rows(3));

    await adapter.writeEvents('C', rows(1));

    expect(written()).toEqual([
      ['A', 3],
      ['B', 3],
    ]);
    await adapter.flush();
    expect(written()).toContainEqual(['C', 1]);
  });

  it('flush waits for a flush already in flight and writes rows buffered since', async () => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { adapter, written } = setup(async (table) => {
      if (table === 'A') await blocked;
    });
    await adapter.writeEvents('A', rows(1));
    const first = adapter.flush();
    await adapter.writeEvents('B', rows(1));

    let settled = false;
    const second = adapter.flush().then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);

    release();
    await Promise.all([first, second]);
    expect(written()).toEqual([
      ['A', 1],
      ['B', 1],
    ]);
  });

  it('logs a failed table write without failing other tables or flush', async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const { adapter, written } = setup(async (table) => {
      if (table === 'A') throw new Error('bad row');
    });
    await adapter.writeEvents('A', rows(1));
    await adapter.writeEvents('B', rows(1));

    await expect(adapter.flush()).resolves.toBeUndefined();
    expect(written()).toEqual([
      ['A', 1],
      ['B', 1],
    ]);
    expect(consoleError).toHaveBeenCalledOnce();
    expect(consoleError.mock.calls[0][0]).toContain(
      'analytics.buffered_write_failed table=A rows=1',
    );
    consoleError.mockRestore();
  });

  it('writes through a write that was waiting on a full buffer when close started', async () => {
    const { adapter, written, close } = setup();
    await adapter.writeEvents('A', rows(3));
    await adapter.writeEvents('B', rows(3));

    const blockedWrite = adapter.writeEvents('C', rows(1));
    await adapter.close();
    await blockedWrite;

    expect(written()).toContainEqual(['C', 1]);
    expect(close).toHaveBeenCalledOnce();
  });

  it('drains before closing and writes through afterwards', async () => {
    const { adapter, written, close } = setup();
    await adapter.writeEvents('A', rows(2));

    await adapter.close();
    expect(written()).toEqual([['A', 2]]);
    expect(close).toHaveBeenCalledOnce();

    await adapter.writeEvents('A', rows(1));
    expect(written()).toEqual([
      ['A', 2],
      ['A', 1],
    ]);
  });
});
