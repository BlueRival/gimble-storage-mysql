// Runs the storage against a real MySQL. GIMBLE_MYSQL_URL names a database the test may make a table and a user in.
import { randomUUID } from 'node:crypto';
import type { Credential } from '@gimble/core';
import { storageChecks } from '@gimble/core/testkit';
import { createPool, type RowDataPacket } from 'mysql2/promise';
import { afterAll, describe, expect, it } from 'vitest';
import { MysqlStorage } from '../../src/index.js';

const url = process.env['GIMBLE_MYSQL_URL'];
if (url === undefined) throw new Error('Set GIMBLE_MYSQL_URL to the address of a test database.');
const tablePrefix = `gimble_test_${randomUUID().slice(0, 8)}_`;
const table = `${tablePrefix}credentials`;
const make = () => new MysqlStorage({ url, tablePrefix });
const pool = createPool(url);
/** A user that may use the table and make none. */
const user = `gimble_${randomUUID().slice(0, 8)}`;

afterAll(async () => {
  await pool.query(`DROP TABLE ${table}`);
  await pool.query(`DROP USER IF EXISTS ${user}`);
  await pool.end();
});

const recordOf = (): Omit<Credential, 'version'> => ({
  id: randomUUID(),
  type: 'example-crm',
  secret: 'secret',
  options: {},
  dueAt: null,
});

function addressOf(name: string, password: string): string {
  const address = new URL(url ?? '');
  [address.username, address.password] = [name, password];
  return address.href;
}

describe('the storage', () => {
  it('makes one table when many processes start at once', async () => {
    const storages = Array.from({ length: 8 }, make);
    await Promise.all(storages.map(async (storage) => storage.start()));
    const record = recordOf();
    await storages[0]?.credentials().create(record);
    expect(await storages[7]?.credentials().get(record.id)).toEqual({ ...record, version: 1 });
    await Promise.all(storages.map(async (storage) => storage.stop()));
  });

  it.each(storageChecks)('$name', async ({ run }) => run(make));

  it('takes ids that differ only in capitals or in spaces at the end for two', async () => {
    const storage = make();
    await storage.start();
    const id = randomUUID();
    for (const each of [`a${id}`, `A${id}`, `a${id} `]) await storage.credentials().create({ ...recordOf(), id: each });
    expect((await storage.credentials().get(`A${id}`))?.id).toBe(`A${id}`);
    await storage.stop();
  });

  it('works for a user who may use the table and make none, and goes on when its connections end', async () => {
    await pool.query(`CREATE USER ${user} IDENTIFIED BY 'gimble-Test-1'`);
    await pool.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${table} TO ${user}`);
    const storage = new MysqlStorage({ url: addressOf(user, 'gimble-Test-1'), tablePrefix });
    await storage.start();
    const record = recordOf();
    await storage.credentials().create(record);
    const own = 'SELECT id FROM information_schema.processlist WHERE user = ?';
    const [connections] = await pool.query<RowDataPacket[]>(own, [user]);
    expect(connections.length).toBeGreaterThan(0);
    for (const { id } of connections) await pool.query(`KILL ${String(id)}`);
    const get = async () => storage.credentials().get(record.id);
    // The storage may not have heard yet that a connection is gone.
    expect(await get().catch(get)).toEqual({ ...record, version: 1 });
    await storage.stop();
  });

  it('finds what is due by an index, however large the table is', async () => {
    const many = Array.from({ length: 5000 }, () => [randomUUID(), 'example-crm', 's', '{}', '2026-01-31T09:00', 1]);
    await pool.query(`INSERT INTO ${table} (id, type, secret, options, due_at, version) VALUES ?`, [many]);
    // MySQL 9 gives a plan as a tree unless it is asked for a table.
    const due = `EXPLAIN FORMAT = TRADITIONAL SELECT id FROM ${table} FORCE INDEX (by_due_at)
      WHERE due_at <= ? ORDER BY due_at LIMIT 5`;
    const [plan] = await pool.query<RowDataPacket[]>(due, ['2020-01-01']);
    expect(plan[0]).toMatchObject({ type: 'range', key: 'by_due_at' });
  });
});
