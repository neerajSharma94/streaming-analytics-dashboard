import type { Pool } from '@driftline/db';
import type { Histogram } from 'prom-client';
import type { QueryResultRow } from 'pg';

/** Thin wrapper that times every analytics query into a histogram labelled by query name. */
export class QueryRunner {
  constructor(
    readonly pool: Pool,
    private histogram?: Histogram<'query'>,
  ) {}

  async query<R extends QueryResultRow>(name: string, sql: string, params: unknown[] = []): Promise<R[]> {
    const end = this.histogram?.startTimer({ query: name });
    try {
      return (await this.pool.query<R>(sql, params)).rows;
    } finally {
      end?.();
    }
  }
}

/** Columns a client may group or filter by. Anything else never reaches SQL. */
export const DIMENSION_COLUMN = {
  path: 'path',
  referrer: 'referrer',
  country: 'country',
  device: 'device',
  browser: 'browser',
  os: 'os',
  event: 'event',
} as const;

export type DimensionKey = keyof typeof DIMENSION_COLUMN;

export interface Filter {
  dimension: Exclude<DimensionKey, 'event'>;
  value: string;
}

/** `to_timestamp($n / 1000.0)` for a millisecond epoch parameter. */
export const tsParam = (n: number) => `to_timestamp($${n} / 1000.0)`;
