// Written from https://dev.mysql.com/doc/refman/8.4/en/innodb-locking-reads.html (row locks and SKIP LOCKED).
import type { Credential, CredentialStore, Hold } from '@gimble/core';
import { z } from 'zod';
import type { Database, Queries, Row, Value } from './database.js';

const Options = z.record(z.string(), z.json());

const columns = 'id, type, secret, options, due_at AS dueAt, version';

function recordOf({ id, type, secret, options, dueAt, version }: Row): Credential {
  return { id, type, secret, options: Options.parse(JSON.parse(options)), dueAt, version };
}

const isFree = '(held_until IS NULL OR held_until <= ?)';

const queriesOf = (table: string) => ({
  create: `INSERT INTO ${table} (id, type, secret, options, due_at, version) VALUES (?, ?, ?, ?, ?, 1)`,
  get: `SELECT ${columns} FROM ${table} WHERE id = ?`,
  update: `UPDATE ${table} SET secret = COALESCE(?, secret), options = COALESCE(?, options),
    due_at = IF(? = 1, ?, due_at), held_until = NULL, version = version + 1 WHERE id = ? AND version = ?`,
  delete: `DELETE FROM ${table} WHERE id = ?`,
  one: `SELECT ${columns} FROM ${table} WHERE id = ? AND ${isFree} FOR UPDATE`,
  // The index is named, because without it more rows than the limit could be locked.
  due: `SELECT ${columns} FROM ${table} FORCE INDEX (by_due_at) WHERE due_at <= ? AND ${isFree}
    ORDER BY due_at LIMIT ? FOR UPDATE SKIP LOCKED`,
  hold: (count: number) => `UPDATE ${table} SET held_until = ?, version = version + 1
    WHERE id IN (${Array(count).fill('?').join(', ')})`,
});

/** The credentials in the table, whose name is quoted already. */
export function credentialsIn(table: string, database: () => Database): CredentialStore {
  const queries = queriesOf(table);

  /** Locks the rows that `sql` finds and holds them. No other process sees them as free in between. */
  const take = async (sql: string, values: readonly Value[], { holdUntil }: Hold) =>
    database().inTransaction(async (on: Queries) => {
      const rows = await on.read(sql, values);
      if (rows.length > 0) await on.change(queries.hold(rows.length), [holdUntil, ...rows.map(({ id }) => id)]);
      return rows.map((row) => recordOf({ ...row, version: row.version + 1 }));
    });

  return {
    create: async ({ id, type, secret, options, dueAt }) => {
      await database().change(queries.create, [id, type, secret, JSON.stringify(options), dueAt]);
    },
    get: async (id) => (await database().read(queries.get, [id])).map(recordOf)[0],
    update: async (id, version, { secret = null, options, dueAt }) => {
      const text = options === undefined ? null : JSON.stringify(options);
      const values = [secret, text, dueAt === undefined ? 0 : 1, dueAt ?? null, id, version];
      return (await database().change(queries.update, values)) === 1;
    },
    delete: async (id) => (await database().change(queries.delete, [id])) === 1,
    claim: async (id, hold) => (await take(queries.one, [id, hold.now], hold))[0],
    // MySQL takes the limit of a prepared query as text.
    claimDue: async ({ limit, ...hold }) => take(queries.due, [hold.now, hold.now, String(limit)], hold),
  };
}
