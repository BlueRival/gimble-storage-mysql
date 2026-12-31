import { type Credential, UsageError } from '@gimble/core';
import * as fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MysqlStorage } from '../../src/index.js';

type Values = readonly (string | number | null)[];

const { made, answers } = vi.hoisted(() => {
  interface MadePool {
    readonly url: string;
    readonly sent: { readonly sql: string; readonly values: Values }[];
    released: number;
    destroyed: number;
    ended: number;
  }
  const answers: { rows: readonly object[]; affectedRows: number; error: Error | undefined; at: string } = {
    rows: [],
    affectedRows: 1,
    error: undefined,
    at: '',
  };
  return { made: new Array<MadePool>(), answers };
});

// A pool that notes what it is sent. It gives `answers.rows`, and fails for a query that has `answers.at` in it.
vi.mock('mysql2/promise', () => ({
  createPool: (url: string) => {
    const own: (typeof made)[number] = { url, sent: [], released: 0, destroyed: 0, ended: 0 };
    made.push(own);
    const send = async (sql: string, values: Values = []) => {
      own.sent.push({ sql, values });
      if (answers.error !== undefined && sql.includes(answers.at)) throw answers.error;
      return Promise.resolve([sql.startsWith('SELECT') ? answers.rows : { affectedRows: answers.affectedRows }]);
    };
    const connection = {
      execute: send,
      query: send,
      release: () => (own.released += 1),
      destroy: () => (own.destroyed += 1),
    };
    return {
      execute: send,
      query: send,
      getConnection: async () => Promise.resolve(connection),
      end: async () => {
        own.ended += 1;
        return Promise.resolve();
      },
    };
  },
}));

afterEach(() => {
  made.length = 0;
  Object.assign(answers, { rows: [], affectedRows: 1, error: undefined, at: '' });
});

const url = 'mysql://user@db.example.com/app';
const hold = { now: '2026-01-31T09:00:00.000Z', holdUntil: '2026-01-31T09:01:00.000Z' };
const row = { id: 'c-1', type: 'acme', secret: 's', options: '{"version":"v1"}', dueAt: hold.now, version: 3 };
const record: Credential = { ...row, options: { version: 'v1' } };

const failing = (code: string) => Object.assign(new Error(`The database says ${code}.`), { code });

async function started() {
  const storage = new MysqlStorage({ url });
  await storage.start();
  const [pool] = made;
  if (pool === undefined) throw new Error('The storage made no pool.');
  pool.sent.length = 0;
  return { store: storage.credentials(), pool };
}

describe('the storage', () => {
  it('connects at start and closes at stop, once each', async () => {
    const storage = new MysqlStorage({ url });
    expect(made).toEqual([]);
    await storage.start();
    await storage.start();
    expect(made).toMatchObject([{ url, ended: 0 }]);
    await storage.stop();
    await storage.stop();
    expect(made[0]?.ended).toBe(1);
    await storage.start();
    expect(made).toHaveLength(2);
  });

  it('makes the table only when it is not there', async () => {
    await new MysqlStorage({ url }).start();
    Object.assign(answers, { error: failing('ER_NO_SUCH_TABLE'), at: 'LIMIT 0' });
    await new MysqlStorage({ url }).start();
    const madeTable = made.map(({ sent }) => sent.some(({ sql }) => sql.startsWith('CREATE TABLE')));
    expect(madeTable).toEqual([false, true]);
  });

  it('closes what it opened when it cannot start, and can be started again', async () => {
    answers.error = failing('ER_ACCESS_DENIED_ERROR');
    const storage = new MysqlStorage({ url });
    await expect(storage.start()).rejects.toThrow('ER_ACCESS_DENIED_ERROR');
    expect(made[0]?.ended).toBe(1);
    answers.error = undefined;
    await storage.start();
    expect(made[1]?.ended).toBe(0);
  });

  it('gives its credentials before start, and says so when they are used before it', async () => {
    const store = new MysqlStorage({ url }).credentials();
    await expect(store.get('c-1')).rejects.toThrow(UsageError);
  });

  it('gives a record as it was stored, and a claimed one with the version it has now', async () => {
    const { store, pool } = await started();
    answers.rows = [{ ...row, held_until: 'x' }];
    expect(await store.get('c-1')).toEqual(record);
    expect(await store.claim('c-1', hold)).toEqual({ ...record, version: 4 });
    expect(await store.claimDue({ ...hold, limit: 5 })).toEqual([{ ...record, version: 4 }]);
    expect([pool.released, pool.destroyed]).toEqual([2, 0]);
  });

  it('holds nothing when there is nothing to claim', async () => {
    const { store, pool } = await started();
    expect([await store.claim('c-1', hold), await store.claimDue({ ...hold, limit: 5 })]).toEqual([undefined, []]);
    expect(pool.sent.filter(({ sql }) => sql.startsWith('UPDATE'))).toEqual([]);
  });

  it('closes the connection of a claim that failed, which undoes it', async () => {
    const { store, pool } = await started();
    Object.assign(answers, { rows: [row], error: failing('ER_LOCK_WAIT_TIMEOUT'), at: 'UPDATE' });
    await expect(store.claim('c-1', hold)).rejects.toThrow('ER_LOCK_WAIT_TIMEOUT');
    expect([pool.released, pool.destroyed]).toEqual([0, 1]);
  });

  it('never puts a value into the text of a query', async () => {
    const { store, pool } = await started();
    answers.rows = [row];
    const send = async (text: string) => {
      pool.sent.length = 0;
      const options = { version: text };
      await store.create({ id: text, type: text, secret: text, options, dueAt: text });
      await store.get(text);
      await store.update(text, 1, { secret: text, options, dueAt: text });
      await store.delete(text);
      await store.claim(text, { now: text, holdUntil: text });
      await store.claimDue({ now: text, holdUntil: text, limit: 1 });
      return pool.sent.map(({ sql }) => sql);
    };
    const expected = await send('plain');
    await fc.assert(
      fc.property(fc.string(), async (text) => {
        expect(await send(text)).toEqual(expected);
      }),
      { seed: 20261231, numRuns: 100 },
    );
  });

  it('changes only the parts that are given, and says whether it did', async () => {
    const { store, pool } = await started();
    expect(await store.update('c-1', 3, {})).toBe(true);
    answers.affectedRows = 0;
    expect(await store.update('c-1', 3, { dueAt: null })).toBe(false);
    expect(await store.delete('c-1')).toBe(false);
    expect(pool.sent.map(({ values }) => values)).toEqual([
      [null, null, 0, null, 'c-1', 3],
      [null, null, 1, null, 'c-1', 3],
      ['c-1'],
    ]);
  });

  it('puts the prefix before the names of its tables, and refuses one that could be SQL', async () => {
    await new MysqlStorage({ url, tablePrefix: 'crm_' }).start();
    expect(made[0]?.sent[0]?.sql).toContain('`crm_credentials`');
    for (const tablePrefix of ['a`; DROP TABLE b', 'A_', 'a.b_', '1_', 'a'.repeat(60)]) {
      expect(() => new MysqlStorage({ url, tablePrefix })).toThrow(UsageError);
    }
  });
});
