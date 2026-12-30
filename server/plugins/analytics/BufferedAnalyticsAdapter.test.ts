import _ from 'lodash';
import { vi } from 'vitest';

import { BufferedAnalyticsAdapter } from './BufferedAnalyticsAdapter.js';
import { NoOpAnalyticsAdapter } from './examples/NoOpAnalyticsAdapter.js';
import type { AnalyticsEventInput } from './types.js';

const options = { flushIntervalMs: 1000, maxBatchRows: 4, maxBufferedRows: 6 };

function rows(count: number, from = 0): AnalyticsEventInput[] {
  return Array.from({ length: count }, (_, i) => ({ id: from + i }));
}

function blocker() {
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { blocked, release };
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
    vi.restoreAllMocks();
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

    await adapter.writeEvents('A', rows(2));
    await vi.advanceTimersByTimeAsync(1000);
    expect(written()).toEqual([
      ['A', 3],
      ['B', 1],
      ['A', 2],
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
    const { blocked, release } = blocker();
    const { adapter, written } = setup(async () => blocked);
    await adapter.writeEvents('A', rows(3));

    let settled = false;
    const write = adapter.writeEvents('B', rows(3)).then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);

    release();
    await write;
    expect(written()).toEqual([
      ['A', 3],
      ['B', 3],
    ]);
  });

  it('flush waits for a flush already in flight and writes rows buffered since', async () => {
    const { blocked, release } = blocker();
    const { adapter, written } = setup(async (table) => {
      if (table === 'A') await blocked;
    });
    await adapter.writeEvents('A', rows(1));
    const first = adapter.flush();
    await vi.advanceTimersByTimeAsync(0);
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

  it('goes back to interval batching after a burst during a slow write', async () => {
    const { adapter, written } = setup(
      async () => new Promise((resolve) => setTimeout(resolve, 100)),
    );
    await adapter.writeEvents('A', rows(4));
    await vi.advanceTimersByTimeAsync(0);
    await adapter.writeEvents('A', rows(4));
    await adapter.writeEvents('A', rows(1));
    await vi.advanceTimersByTimeAsync(100);
    await adapter.writeEvents('A', rows(1));
    await vi.advanceTimersByTimeAsync(500);

    expect(written()).toEqual([
      ['A', 4],
      ['A', 4],
      ['A', 1],
    ]);
  });

  it('drops and logs only the bad row of a failed batch', async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    let stored: unknown[] = [];
    const { adapter, written } = setup(async (_table, events) => {
      const ids = events.map((it) => it.id);
      if (ids.includes(2)) throw new Error('bad row');
      stored = [...stored, ...ids];
    });
    await adapter.writeEvents('A', rows(5));

    await expect(adapter.flush()).resolves.toBeUndefined();
    expect(_.sortBy(stored)).toEqual([0, 1, 3, 4]);
    expect(written()).not.toContainEqual(['A', 5]);
    expect(consoleError).toHaveBeenCalledOnce();
    expect(consoleError.mock.calls[0][0]).toContain(
      'analytics.buffered_write_failed table=A rows=1',
    );
  });

  it('stops retrying once both halves fail, without failing other tables', async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const { adapter, written } = setup(async (table) => {
      if (table === 'A') throw new Error('table is missing');
    });
    await adapter.writeEvents('A', rows(3));
    await adapter.writeEvents('B', rows(1));

    await expect(adapter.flush()).resolves.toBeUndefined();
    expect(written()).toEqual([
      ['A', 3],
      ['B', 1],
      ['A', 2],
      ['A', 1],
    ]);
    expect(consoleError).toHaveBeenCalledOnce();
    expect(consoleError.mock.calls[0][0]).toContain(
      'analytics.buffered_write_failed table=A rows=3',
    );
  });

  it('does not retry a timed-out write, which may have been stored', async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const { adapter, written } = setup(async () => {
      throw new Error('Timeout error.');
    });
    await adapter.writeEvents('A', rows(3));

    await expect(adapter.flush()).resolves.toBeUndefined();
    expect(written()).toEqual([['A', 3]]);
    expect(consoleError).toHaveBeenCalledOnce();
  });

  it('writes rows from waiting writers before closing the wrapped adapter', async () => {
    const { blocked, release } = blocker();
    let stored = 0;
    let storedAtClose = 0;
    const { adapter, close } = setup(async (_table, events) => {
      await blocked;
      stored += events.length;
    });
    close.mockImplementation(async () => {
      storedAtClose = stored;
    });
    const writes = [
      adapter.writeEvents('A', rows(6)),
      adapter.writeEvents('B', rows(6)),
      adapter.writeEvents('C', rows(1)),
      adapter.close(),
    ];

    release();
    await Promise.all(writes);

    expect(storedAtClose).toBe(13);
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
