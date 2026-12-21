import type {
  CDCChange,
  CDCConfig,
} from '../../storage/dataWarehouse/IDataWarehouseAnalytics.js';
import { logErrorJson } from '../../utils/logging.js';
import type SafeTracer from '../../utils/SafeTracer.js';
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
  maxBatchRows: number;
  /** Writers wait for a flush once this many rows are buffered. */
  maxBufferedRows: number;
}

/**
 * Buffers analytics rows per table and writes each table in one insert per
 * flush, because stores like ClickHouse pay a fixed cost per insert.
 *
 * `writeEvents` resolves once the rows are buffered. A write with
 * `batchTimeout: 0`, a write of at least `maxBatchRows` rows, and any write
 * after `close()` goes straight to the wrapped adapter. Failed flushes are
 * logged, not thrown, since the writers have already returned.
 */
export class BufferedAnalyticsAdapter implements IAnalyticsAdapter {
  readonly name: string;

  private readonly buffers = new Map<string, AnalyticsEventInput[]>();
  private bufferedRows = 0;
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<void> | undefined;
  private closed = false;

  constructor(
    private readonly inner: IAnalyticsAdapter,
    private readonly options: BufferedAnalyticsOptions,
  ) {
    this.name = inner.name;
  }

  async writeEvents(
    table: string,
    events: readonly AnalyticsEventInput[],
    options?: AnalyticsWriteOptions,
  ): Promise<void> {
    if (events.length === 0) {
      return;
    }
    if (
      this.closed ||
      options?.batchTimeout === 0 ||
      events.length >= this.options.maxBatchRows
    ) {
      return this.inner.writeEvents(table, events, options);
    }

    while (
      this.bufferedRows > 0 &&
      this.bufferedRows + events.length > this.options.maxBufferedRows
    ) {
      await this.flush();
    }

    // Rows are held by reference until the flush; callers build fresh row
    // objects per call and don't mutate them afterwards.
    const buffer = this.buffers.get(table) ?? [];
    buffer.push(...events);
    this.buffers.set(table, buffer);
    this.bufferedRows += events.length;

    if (buffer.length >= this.options.maxBatchRows) {
      this.flushInBackground();
    } else {
      this.timer ??= setTimeout(
        () => this.flushInBackground(),
        this.options.flushIntervalMs,
      ).unref();
    }
  }

  /** Resolves once every row buffered before the call has been written. */
  async flush(): Promise<void> {
    while (this.inFlight) {
      await this.inFlight;
    }
    if (this.bufferedRows === 0) {
      return;
    }
    this.inFlight = this.writeBuffered().finally(() => {
      this.inFlight = undefined;
    });
    await this.inFlight;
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

  async createCDCStream<TableName extends string>(
    config: CDCConfig<TableName>,
  ): Promise<void> {
    if (!this.inner.createCDCStream) {
      throw new Error(`Analytics adapter "${this.name}" does not support CDC.`);
    }
    return this.inner.createCDCStream(config);
  }

  async consumeCDCChanges<T = unknown>(
    streamName: string,
    callback: (changes: CDCChange<T>[]) => Promise<void>,
    tracer?: SafeTracer,
  ): Promise<void> {
    if (!this.inner.consumeCDCChanges) {
      throw new Error(`Analytics adapter "${this.name}" does not support CDC.`);
    }
    return this.inner.consumeCDCChanges(streamName, callback, tracer);
  }

  supportsCDC(): boolean {
    return this.inner.supportsCDC?.() ?? false;
  }

  private flushInBackground(): void {
    this.flush().catch((error: unknown) => {
      // eslint-disable-next-line no-restricted-syntax
      logErrorJson({ message: 'analytics.buffered_flush_failed', error });
    });
  }

  private async writeBuffered(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    const batches = [...this.buffers];
    this.buffers.clear();
    this.bufferedRows = 0;

    await Promise.all(
      batches.map(async ([table, rows]) => {
        try {
          await this.inner.writeEvents(table, rows);
        } catch (error) {
          // eslint-disable-next-line no-restricted-syntax
          logErrorJson({
            message: `analytics.buffered_write_failed table=${table} rows=${rows.length}`,
            error,
          });
        }
      }),
    );
  }
}
