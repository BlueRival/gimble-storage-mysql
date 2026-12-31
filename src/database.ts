// Written from https://sidorares.github.io/node-mysql2/docs and
// https://dev.mysql.com/doc/refman/8.4/en/innodb-transaction-isolation-levels.html.
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';

export type Value = string | number | null;

/** A record as the table has it. */
export interface Row {
  readonly id: string;
  readonly type: string;
  readonly secret: string;
  readonly options: string;
  readonly dueAt: string | null;
  readonly version: number;
}

export interface Queries {
  readonly read: (sql: string, values: readonly Value[]) => Promise<readonly Row[]>;
  /** Gives how many rows the query added, changed or deleted. */
  readonly change: (sql: string, values: readonly Value[]) => Promise<number>;
}

export interface Database extends Queries {
  /** Runs `work` in one transaction. When `work` fails, nothing it did stays. */
  readonly inTransaction: <T>(work: (on: Queries) => Promise<T>) => Promise<T>;
}

const queriesOn = (on: Pick<PoolConnection, 'execute'>): Queries => ({
  read: async (sql, values) => (await on.execute<(Row & RowDataPacket)[]>(sql, [...values]))[0],
  change: async (sql, values) => (await on.execute<ResultSetHeader>(sql, [...values]))[0].affectedRows,
});

export const databaseOf = (pool: Pool): Database => ({
  ...queriesOn(pool),
  inTransaction: async (work) => {
    const connection = await pool.getConnection();
    try {
      // The usual level also locks the gaps between rows, which stops other processes from adding records.
      await connection.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await connection.query('START TRANSACTION');
      const result = await work(queriesOn(connection));
      await connection.query('COMMIT');
      connection.release();
      return result;
    } catch (error) {
      // Closing the connection undoes its open transaction.
      connection.destroy();
      throw error;
    }
  },
});
