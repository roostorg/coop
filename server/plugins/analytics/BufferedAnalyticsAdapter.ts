import _ from 'lodash';

import { logErrorJson } from '../../utils/logging.js';
import { isClientTimeoutError } from './adapters/clickhouseRetry.js';
import type { IAnalyticsAdapter } from './IAnalyticsAdapter.js';
import type {
  AnalyticsEventInput,
  AnalyticsQueryResult,
  AnalyticsWriteOptions,
} from './types.js';

export interface BufferedAnalyticsOptions {
  /** Longest a buffered row waits before it is written. */
  flushIntervalMs: number;
  /** A table buffer this large is written without waiting for the timer. */
  maxBatchRows?: number;
  /** Writers wait for a flush once this many rows are buffered. */
  maxBufferedRows?: number;
}

/**
 * Buffers analytics rows per table and writes them in batches, because stores
 * like ClickHouse pay a fixed cost per insert.
 *
 * `writeEvents` resolves once the rows are buffered. A write with
 * `batchTimeout: 0`, and any write after `close()`, goes straight to the
 * wrapped adapter. Rows that can't be written are logged and dropped, not
 * thrown, since the writers have already returned.
 */
export class BufferedAnalyticsAdapter implements IAnalyticsAdapter {
  readonly name: string;

  private readonly flushIntervalMs: number;
  private readonly maxBatchRows: number;
  private readonly maxBufferedRows: number;
  private readonly buffers = new Map<string, AnalyticsEventInput[]>();
  private bufferedRows = 0;
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<void> | undefined;
  private queuedFlush: Promise<void> | undefined;
  private closed = false;

  constructor(
    private readonly inner: IAnalyticsAdapter,
    options: BufferedAnalyticsOptions,
  ) {
    this.name = inner.name;
    this.flushIntervalMs = options.flushIntervalMs;
    this.maxBatchRows = options.maxBatchRows ?? 500;
    this.maxBufferedRows = options.maxBufferedRows ?? 20 * this.maxBatchRows;
  }

  async writeEvents(
    table: string,
    events: readonly AnalyticsEventInput[],
    options?: AnalyticsWriteOptions,
  ): Promise<void> {
    if (events.length === 0) {
      return;
    }
    if (this.closed || options?.batchTimeout === 0) {
      return this.inner.writeEvents(table, events, options);
    }

    // Rows are held by reference until the flush; callers build fresh row
    // objects per call and don't mutate them afterwards.
    const buffer = this.buffers.get(table) ?? [];
    buffer.push(...events);
    this.buffers.set(table, buffer);
    this.bufferedRows += events.length;

    // Wait only after buffering, so the flush in close() covers this write.
    if (this.bufferedRows >= this.maxBufferedRows) {
      await this.flush();
    } else if (buffer.length >= this.maxBatchRows) {
      this.flushInBackground();
    } else {
      this.timer ??= setTimeout(
        () => this.flushInBackground(),
        this.flushIntervalMs,
      ).unref();
    }
  }

  /** Resolves once every row buffered before the call is written or dropped. */
  async flush(): Promise<void> {
    this.queuedFlush ??= this.flushAfterCurrent();
    await this.queuedFlush;
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.flush();
    await this.inner.close();
  }

  async query<T = AnalyticsQueryResult>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<readonly T[]> {
    return this.inner.query<T>(sql, params);
  }

  private flushInBackground(): void {
    this.flush().catch((error: unknown) => {
      // eslint-disable-next-line no-restricted-syntax
      logErrorJson({ message: 'analytics.buffered_flush_failed', error });
    });
  }

  /** Callers share one queued flush, so a slow insert can't build up a backlog. */
  private async flushAfterCurrent(): Promise<void> {
    await Promise.allSettled([this.inFlight]);
    this.queuedFlush = undefined;
    this.inFlight = this.writeBuffered();
    await this.inFlight;
  }

  private async writeBuffered(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    const batches = [...this.buffers];
    this.buffers.clear();
    this.bufferedRows = 0;

    await Promise.all(
      batches.map(async ([table, rows]) => {
        // One insert per call, so a retry covers only the insert that failed.
        for (const batch of _.chunk(rows, this.maxBatchRows)) {
          try {
            await this.inner.writeEvents(table, batch);
          } catch (error) {
            await this.retryInHalves(table, batch, error);
          }
        }
      }),
    );
  }

  /** Narrows a failed batch to its bad row; gives up if both halves fail. */
  private async retryInHalves(
    table: string,
    rows: readonly AnalyticsEventInput[],
    error: unknown,
  ): Promise<void> {
    // A timed-out insert may still have been stored; retrying could repeat it.
    if (rows.length > 1 && !isClientTimeoutError(error)) {
      const halves = _.chunk(rows, Math.ceil(rows.length / 2));
      const results = await Promise.all(
        halves.map(async (half) =>
          this.inner.writeEvents(table, half).then(
            () => undefined,
            (halfError: unknown) => ({ rows: half, error: halfError }),
          ),
        ),
      );
      const failures = _.compact(results);
      if (failures.length === 0) {
        return;
      }
      if (failures.length === 1) {
        return this.retryInHalves(table, failures[0].rows, failures[0].error);
      }
    }
    // eslint-disable-next-line no-restricted-syntax
    logErrorJson({
      message: `analytics.buffered_write_failed table=${table} rows=${rows.length}`,
      error,
    });
  }
}
