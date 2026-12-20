import {publicAccount} from './accounts.js';

const columns = 'description, updated_at AS descriptionUpdatedAt';

// Only the authenticated directory uses this lookup. Keep routing independent.
export async function withDescriptions(db, directory, configured) {
  const accounts = [...directory.values()].map(publicAccount);
  const ids = accounts.filter(a => a.enabled).map(a => a.id);
  if (!ids.length) return accounts;
  let byId;
  try {
    const {results} = await db.prepare(`SELECT actor, managed, ${columns} FROM pb_descriptions
      WHERE actor IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)).all();
    byId = new Map(results.map(row => [row.actor, row]));
  } catch (error) {
    if (!/no such table: (?:main\.)?pb_descriptions\b/i.test(error.message)) throw error;
    console.warn('Postbox directory lacks descriptions. Apply pending migrations.');
    return accounts;
  }
  for (const account of accounts) {
    const row = byId.get(account.id);
    if (row && row.managed === Number(!configured.has(account.id))) {
      account.description = row.description;
      account.descriptionUpdatedAt = row.descriptionUpdatedAt;
    }
  }
  return accounts;
}

export async function describe(db, identity, configured, body, check) {
  const {id, digest} = identity;
  const managed = Number(!configured);
  const read = db.prepare(`SELECT ${columns} FROM pb_descriptions
    WHERE actor=? AND managed=?`).bind(id, managed);
  if (body === null) return await read.first() ?? {};

  check(Object.keys(body).length === 1 && typeof body.description === 'string',
    'Expected only a description string.');
  const plain = body.description.replace(/\r\n?/g, '\n');
  check(!/[\p{Cc}\p{Cs}\u202A-\u202E\u2066-\u2069]/u.test(plain.replaceAll('\n', '')),
    'Use plain text with ordinary line breaks.');
  const value = plain.trim();
  check([...value].length <= 500, 'Use at most 500 Unicode code points.');

  // Recheck the managed credential in the same batch as the write. A concurrent
  // key rotation or change of account kind must not permit an old writer.
  const valid = 'SELECT 1 FROM pb_accounts WHERE id=? AND digest=?';
  const guard = configured ? '1' : `EXISTS (${valid})`;
  const params = configured ? [] : [id, digest];
  const write = value
    ? db.prepare(`INSERT INTO pb_descriptions(actor,managed,description,updated_at)
        SELECT ?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE ${guard}
        ON CONFLICT(actor) DO UPDATE SET description=excluded.description, updated_at=excluded.updated_at
        WHERE managed=excluded.managed AND description<>excluded.description`)
      .bind(id, managed, value, ...params)
    : db.prepare(`DELETE FROM pb_descriptions WHERE actor=? AND managed=? AND ${guard}`)
      .bind(id, managed, ...params);
  const [_, current, auth] = await db.batch([write, read,
    ...(!configured ? [db.prepare(valid).bind(...params)] : [])]);
  check(configured || auth.results.length, 'Account credential changed.', 409);
  const row = current.results[0];
  check(!value || row, 'Account ownership changed. Contact the operator.', 409);
  return row ?? {};
}
