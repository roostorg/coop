/* eslint-disable max-classes-per-file -- Keep the factory's private adapter implementations together. */
/**
 * Factory for creating data warehouse instances based on configuration
 */

import { type Kysely } from 'kysely';

import {
  safeGetEnvInt,
  safeGetEnvNonNegativeInt,
} from '../../iocContainer/utils.js';
import {
  BufferedAnalyticsAdapter,
  ClickhouseAnalyticsAdapter as ClickhouseAnalyticsPlugin,
  NoOpAnalyticsAdapter,
  type BufferedAnalyticsOptions,
  type IAnalyticsAdapter,
} from '../../plugins/analytics/index.js';
import {
  ClickhouseWarehouseAdapter,
  NoOpWarehouseAdapter,
  type IWarehouseAdapter,
} from '../../plugins/warehouse/index.js';
import { assertUnreachable } from '../../utils/misc.js';
import type SafeTracer from '../../utils/SafeTracer.js';
import {
  ClickhouseKyselyAdapter,
  type ClickhouseConnectionSettings,
} from './ClickhouseAdapter.js';
import {
  type DataWarehousePoolSettings,
  type IDataWarehouse,
  type IDataWarehouseDialect,
  type DataWarehouseProvider as IDataWarehouseProvider,
  type TransactionFunction,
} from './IDataWarehouse.js';
import type {
  AnalyticsSchema,
  BulkWriteConfig,
  CDCChange,
  CDCConfig,
  IDataWarehouseAnalytics,
} from './IDataWarehouseAnalytics.js';
import { PostgresAnalyticsAdapter } from './PostgresAnalyticsAdapter.js';

/**
 * Concrete data warehouse providers
 * Extend this type to add new warehouse implementations
 */
export type DataWarehouseProvider = 'clickhouse' | 'postgresql' | 'noop';

export type AnalyticsProvider = 'clickhouse' | 'postgresql' | 'noop';

// Re-export the interface provider type for external use
export type { IDataWarehouseProvider };

export type DataWarehouseConfig =
  | {
      provider: 'clickhouse';
      connection: ClickhouseConnectionSettings;
      pool?: DataWarehousePoolSettings;
      analyticsProvider?: AnalyticsProvider;
      /** Unset writes each analytics call straight to ClickHouse. */
      analyticsBatch?: BufferedAnalyticsOptions;
    }
  | {
      provider: 'postgresql';
      connection: {
        host: string;
        port?: number;
        username: string;
        password: string;
        database: string;
      };
      pool?: DataWarehousePoolSettings;
      analyticsProvider?: AnalyticsProvider;
    }
  | {
      provider: 'noop';
      analyticsProvider?: AnalyticsProvider;
    };

class NoOpKyselyDialect implements IDataWarehouseDialect {
  getKyselyInstance(): Kysely<any> {
    // Return a proxy so services can hold a Kysely reference without
    // crashing at startup; any attempt to build or execute a query throws.
    return new Proxy({} as Kysely<any>, {
      get(_target, prop) {
        if (prop === 'destroy') return async () => {};
        if (prop === 'then') return undefined; // not thenable
        if (typeof prop === 'symbol') return undefined;
        return () => {
          throw new Error('NoOp dialect: Kysely queries are not supported');
        };
      },
    });
  }
  async destroy(): Promise<void> {}
}

class WarehouseAdapterBridge implements IDataWarehouse {
  constructor(
    private readonly provider: DataWarehouseProvider,
    private readonly adapter: IWarehouseAdapter,
  ) {}

  async query(
    query: string,
    tracer: SafeTracer,
    binds: readonly unknown[] = [],
  ): Promise<unknown[]> {
    const runQuery = async () => {
      const rows = await this.adapter.query(query, binds);
      return Array.from(rows) as unknown[];
    };

    return tracer.addActiveSpan(
      {
        resource: `${this.provider}.client`,
        operation: `${this.provider}.query`,
      },
      runQuery,
    );
  }

  async transaction<T>(fn: TransactionFunction<T>): Promise<T> {
    return this.adapter.transaction(async (warehouseQuery) => {
      return fn(async (statement, parameters = []) => {
        const rows = await warehouseQuery(statement, parameters);
        return Array.from(rows);
      });
    });
  }

  start(): void {
    const maybeStart = (this.adapter as { start?: () => void }).start;
    if (typeof maybeStart === 'function') {
      maybeStart.call(this.adapter);
    }
  }

  async close(): Promise<void> {
    await this.adapter.flush();
    await this.adapter.close();
  }

  getProvider(): DataWarehouseProvider {
    return this.provider;
  }
}

class AnalyticsAdapterBridge implements IDataWarehouseAnalytics {
  constructor(
    private readonly provider: DataWarehouseProvider,
    private readonly adapter: IAnalyticsAdapter,
  ) {}

  async bulkWrite<TableName extends keyof AnalyticsSchema>(
    tableName: TableName,
    rows: readonly AnalyticsSchema[TableName][],
    config?: BulkWriteConfig,
  ): Promise<void> {
    await this.adapter.writeEvents(
      tableName,
      rows,
      config?.batchTimeout !== undefined
        ? { batchTimeout: config.batchTimeout }
        : undefined,
    );
  }

  async createCDCStream<TableName extends string>(
    config: CDCConfig<TableName>,
  ): Promise<void> {
    if (!this.adapter.createCDCStream) {
      throw new Error(
        `Analytics adapter "${this.provider}" does not support CDC streams.`,
      );
    }
    await this.adapter.createCDCStream(config);
  }

  async consumeCDCChanges<T = unknown>(
    streamName: string,
    callback: (changes: CDCChange<T>[]) => Promise<void>,
    tracer: SafeTracer,
  ): Promise<void> {
    if (!this.adapter.consumeCDCChanges) {
      throw new Error(
        `Analytics adapter "${this.provider}" does not support CDC consumption.`,
      );
    }
    await this.adapter.consumeCDCChanges(streamName, callback, tracer);
  }

  supportsCDC(): boolean {
    return this.adapter.supportsCDC?.() ?? false;
  }

  async flushPendingWrites(): Promise<void> {
    await this.adapter.flush();
  }

  async close(): Promise<void> {
    await this.adapter.flush();
    await this.adapter.close();
  }
}

function analyticsBatchFromEnv(): BufferedAnalyticsOptions | undefined {
  const flushIntervalMs = safeGetEnvNonNegativeInt(
    'ANALYTICS_BATCH_FLUSH_MS',
    1000,
  );
  if (flushIntervalMs === 0) {
    return undefined;
  }
  return {
    flushIntervalMs,
    maxBatchRows: safeGetEnvInt('ANALYTICS_BATCH_MAX_ROWS', 2000),
    maxBufferedRows: safeGetEnvInt('ANALYTICS_BATCH_MAX_BUFFERED_ROWS', 20000),
  };
}

/**
 * Factory class for creating data warehouse instances
 */
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export class DataWarehouseFactory {
  /**
   * Create a data warehouse instance based on the provided configuration
   */
  static createDataWarehouse(config: DataWarehouseConfig): IDataWarehouse {
    switch (config.provider) {
      case 'noop':
        return new WarehouseAdapterBridge('noop', new NoOpWarehouseAdapter());
      case 'clickhouse':
        return new WarehouseAdapterBridge(
          'clickhouse',
          new ClickhouseWarehouseAdapter({
            connection: config.connection,
          }),
        );
      case 'postgresql':
        return new WarehouseAdapterBridge(
          'postgresql',
          new NoOpWarehouseAdapter(),
        );
      default:
        return assertUnreachable(
          config,
          `Unknown data warehouse provider: ${
            (config as DataWarehouseConfig).provider
          }`,
        );
    }
  }

  /**
   * Create a Kysely dialect instance based on the provided configuration
   */
  static createKyselyDialect(
    config: DataWarehouseConfig,
  ): IDataWarehouseDialect {
    switch (config.provider) {
      case 'clickhouse':
        return new ClickhouseKyselyAdapter(config.connection, config.pool);
      case 'postgresql':
        throw new Error('PostgreSQL Kysely dialect not yet implemented');
      case 'noop':
        return new NoOpKyselyDialect();
      default:
        return assertUnreachable(
          config,
          `Unknown data warehouse provider: ${
            (config as DataWarehouseConfig).provider
          }`,
        );
    }
  }

  /**
   * Create an analytics adapter for warehouse-specific analytics features
   * (bulk writes, CDC, logging)
   */
  static createAnalyticsAdapter(
    config: DataWarehouseConfig,
    dialect?: IDataWarehouseDialect,
  ): IDataWarehouseAnalytics {
    const analyticsProvider = config.analyticsProvider ?? config.provider;

    switch (analyticsProvider) {
      case 'noop':
        return new AnalyticsAdapterBridge('noop', new NoOpAnalyticsAdapter());
      case 'clickhouse': {
        if (config.provider !== 'clickhouse') {
          throw new Error(
            'Clickhouse analytics provider requires the clickhouse warehouse configuration.',
          );
        }
        const clickhouse = new ClickhouseAnalyticsPlugin({
          connection: config.connection,
        });
        return new AnalyticsAdapterBridge(
          'clickhouse',
          config.analyticsBatch
            ? new BufferedAnalyticsAdapter(clickhouse, config.analyticsBatch)
            : clickhouse,
        );
      }
      case 'postgresql': {
        const pgKysely = dialect?.getKyselyInstance();
        if (!pgKysely) {
          throw new Error('PostgreSQL analytics requires Kysely instance');
        }
        return new PostgresAnalyticsAdapter(pgKysely);
      }
      default:
        return assertUnreachable(
          analyticsProvider,
          `Unknown analytics provider: ${analyticsProvider as string}`,
        );
    }
  }

  /**
   * Create configuration from environment variables
   */

  static createConfigFromEnv(): DataWarehouseConfig {
    const provider = (process.env.WAREHOUSE_ADAPTER ??
      process.env.DATA_WAREHOUSE_PROVIDER ??
      'clickhouse') as DataWarehouseProvider;
    const analyticsProvider = (process.env.ANALYTICS_ADAPTER ??
      provider) as AnalyticsProvider;

    switch (provider) {
      case 'noop':
        return {
          provider: 'noop',
          analyticsProvider,
        };
      case 'clickhouse':
        return {
          provider: 'clickhouse',
          analyticsProvider,
          connection: {
            host: process.env.CLICKHOUSE_HOST ?? 'localhost',
            port: process.env.CLICKHOUSE_PORT
              ? parseInt(process.env.CLICKHOUSE_PORT)
              : 8123,
            username: process.env.CLICKHOUSE_USERNAME ?? 'default',
            password: process.env.CLICKHOUSE_PASSWORD ?? '',
            database: process.env.CLICKHOUSE_DATABASE ?? 'default',
            protocol: (process.env.CLICKHOUSE_PROTOCOL ?? 'http') as
              'http' | 'https',
          },
          pool: {
            max: process.env.CLICKHOUSE_POOL_SIZE
              ? parseInt(process.env.CLICKHOUSE_POOL_SIZE)
              : 10,
          },
          analyticsBatch: analyticsBatchFromEnv(),
        };
      case 'postgresql':
        return {
          provider: 'postgresql',
          analyticsProvider,
          connection: {
            host: process.env.POSTGRES_HOST ?? 'localhost',
            port: process.env.POSTGRES_PORT
              ? parseInt(process.env.POSTGRES_PORT)
              : undefined,
            username: process.env.POSTGRES_USERNAME ?? 'postgres',
            password: process.env.POSTGRES_PASSWORD ?? '',
            database: process.env.POSTGRES_DATABASE ?? 'postgres',
          },
        };
      default:
        return assertUnreachable(
          provider,
          `Unknown data warehouse provider: ${provider as string}`,
        );
    }
  }
}
