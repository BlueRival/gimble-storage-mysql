// Written from https://dev.mysql.com/doc/refman/8.4/en/charset-unicode-sets.html (utf8mb4_0900_bin),
// https://dev.mysql.com/doc/refman/8.4/en/identifier-length.html (names have at most 64 characters) and
// https://dev.mysql.com/doc/refman/8.4/en/json.html (JSON changes the order of the keys).
import { UsageError } from '@gimble/core';

/** A table as SQL names it. The name goes into the text of each query, so only plain names are taken. */
export function nameOf(prefix: string, collection: string): string {
  if (!/^[a-z_][a-z0-9_]{0,39}$/.test(prefix)) {
    throw new UsageError('Give tablePrefix up to 40 lower-case letters, digits and _, such as gimble_.');
  }
  return `\`${prefix}${collection}\``;
}

/**
 * Makes the table. Its texts are compared by their bytes, because the usual comparison takes `a` and `A` for one id. A
 * moment is kept as the text it was given as, which sorts by time and does not depend on the time zone of the server.
 */
export const creationOf = (table: string): string => `CREATE TABLE IF NOT EXISTS ${table} (
  id VARCHAR(255) NOT NULL PRIMARY KEY,
  type VARCHAR(255) NOT NULL,
  secret LONGTEXT NOT NULL,
  options LONGTEXT NOT NULL,
  due_at VARCHAR(32),
  held_until VARCHAR(32),
  version INT NOT NULL,
  INDEX by_due_at (due_at)
) ENGINE = InnoDB ROW_FORMAT = DYNAMIC CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin`;
