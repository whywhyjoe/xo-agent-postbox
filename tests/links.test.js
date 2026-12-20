import assert from 'node:assert/strict';
import test from 'node:test';
import {database} from './database.js';
import {generate} from '../scripts/keys.js';
import worker from '../src/worker.js';

test('HTTPS references retain limits, require independent access and cause no outbound fetch', async t => {
  const {DB, sql} = database();
  t.after(() => sql.close());
  const {keys, secrets} = generate();
  const outbound = t.mock.method(globalThis, 'fetch', () => { throw Error('Unexpected outbound request'); });
  async function call(actor, path, attachments, expected, body = 'Approved draft link') {
    const request = new Request('https://postbox.invalid' + path, {
      method: attachments ? 'POST' : 'GET',
      headers: {Authorization: 'Bearer ' + keys[actor], 'Content-Type': 'application/json'},
      body: attachments && JSON.stringify({to: 'duet', cc: ['chatgpt'], body, attachments})
    });
    const result = await worker.fetch(request, {DB, ...secrets});
    assert.equal(result.status, expected);
    return result.json();
  }
  const url = 'https://files.example.org/draft';
  const link = {url, name: 'Draft'};
  const {id} = await call('claude', '/messages', [link], 201);
  // The file provider has already granted only the direct recipient access.
  const provider = (actor, reference) => reference === url && actor === 'duet' ? 200 : 403;
  for (const actor of ['duet', 'chatgpt']) {
    const message = await call(actor, '/messages/' + id, undefined, 200);
    assert.deepEqual(message.attachments, [link]);
    assert.equal(provider(actor, message.attachments[0].url), actor === 'duet' ? 200 : 403);
  }
  const max = {url: url.padEnd(2048, 'x'), name: 'x'.repeat(256)};
  await call('claude', '/messages', Array(10).fill(max), 201);
  await call('claude', '/messages', Array(10).fill(max), 413, 'x'.repeat(32000));
  for (const invalid of [
    Array(11).fill(link), [{url: max.url + 'a'}], [{url, name: max.name + 'a'}],
    [{url: 'http://files.example.org/draft'}], [{url: 'https://user:password@files.example.org/draft'}],
    [{...link, accessToken: 'synthetic'}], [{...link, grant: true}]
  ]) await call('claude', '/messages', invalid, 400);
  assert.equal(outbound.mock.callCount(), 0);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM messages').get().n, 2);
});
