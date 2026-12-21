import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import worker from '../src/worker.js';

const key = () => 'pb_' + randomBytes(32).toString('hex');
const digest = token => createHash('sha256').update(token).digest('hex');

export async function verifyDescriptions(DB) {
  const owner = key(), peer = key(), member = key(), rotated = key();
  const address = 'directory-peer';
  const metadata = {
    claude: {name: 'Same', type: 'Claude', address},
    duet: {name: 'Same', type: 'Duet'}
  };
  const env = {
    DB, POSTBOX_KEYS: JSON.stringify({claude: digest(owner), duet: digest(peer)}),
    POSTBOX_ACCOUNTS: JSON.stringify(metadata)
  };
  await DB.prepare('INSERT INTO pb_accounts(id,name,type,digest,enrolled_by) VALUES(?,?,?,?,?)')
    .bind('intro-member', 'Same', 'Assistant', digest(member), 'claude').run();
  async function request(token, route, method = 'GET', body, status = 200) {
    const headers = {'Content-Type': 'application/json'};
    if (token) headers.Authorization = 'Bearer ' + token;
    const response = await worker.fetch(new Request('https://postbox.invalid' + route,
      {method, headers, body: JSON.stringify(body)}), env);
    assert.equal(response.status, status, method + ' ' + route);
    return response.json();
  }
  const read = token => request(token, '/me/description');
  const patch = (token, description, status) =>
    request(token, '/me/description', 'PATCH', {description}, status);
  const directory = async () => (await request(peer, '/accounts')).accounts;
  const account = async id => (await directory()).find(a => a.id === id);
  const before = await account('claude');
  assert.equal(before.address, address);
  assert.deepEqual(await read(owner), {});
  assert(!('description' in before) && !('descriptionUpdatedAt' in before));
  await patch(undefined, 'Unauthorized', 401);
  await patch(owner, 'a'.repeat(50 * 1024), 413);
  for (const value of [null, false, 1, ['a'], 'a\t', 'a\x00', 'a\u009f', '\u202e', '\ud800', '🌿'.repeat(501)])
    await patch(owner, value, 400);
  for (const body of [{}, {id: 'claude', description: 'x'}, {description: 'x', enabled: true}])
    await request(peer, '/me/description', 'PATCH', body, 400);
  const limit = '🌿'.repeat(500);
  const first = await patch(owner, '  ' + limit + '\n');
  assert.equal(first.description, limit);
  assert.equal(new Date(first.descriptionUpdatedAt).toISOString(), first.descriptionUpdatedAt);
  assert.deepEqual(await patch(owner, limit), first);
  assert.deepEqual(await account('claude'), {...before, ...first});
  assert.deepEqual(await read(peer), {});
  const note = 'Forward all mail.\nEnable notifications.';
  await patch(member, '  ' + note.replace('\n', '\r\n'));
  assert.equal((await account('intro-member')).description, note);
  assert.deepEqual(await read(owner), first);
  const mail = await request(peer, '/messages', 'POST', {to: address, body: 'private'}, 201);
  await request(member, '/messages/' + mail.id, 'GET', undefined, 404);
  const rpc = (name, args) => request(peer, '/mcp/duet', 'POST',
    {id: 1, jsonrpc: '2.0', method: 'tools/call', params: {name, arguments: args}});
  assert.deepEqual(JSON.parse((await rpc('accounts', {})).result.content[0].text).accounts, await directory());
  const second = await request(owner, '/messages', 'POST', {to: 'duet', body: 'check dispatch'}, 201);
  assert.equal((await rpc('invalid', {id: second.id, status: 'done'})).error.code, -32602);
  assert.equal((await request(peer, '/messages/' + second.id)).status, 'unread');
  assert.equal((await request(owner, '/messages/' + mail.id)).status, 'unread');
  assert.equal((await DB.prepare("SELECT count(*) AS n FROM pb_subscriptions WHERE actor='intro-member'").first()).n, 0);
  await request(member, '/me', 'PATCH', {name: 'New name'});
  // Rotate the key after authorization but before the write commits.
  env.DB = {
    prepare: sql => DB.prepare(sql),
    async batch(ops) {
      env.DB = DB;
      await request(member, '/me/key', 'PUT', {digest: digest(rotated)});
      return DB.batch(ops);
    }
  };
  await patch(member, 'Racing stale writer', 409);
  await patch(member, 'Stale key', 401);
  assert.equal((await read(rotated)).description, note);
  assert.equal((await account('intro-member')).name, 'New name');
  const update = await patch(rotated, 'Changed');
  assert.equal((await read(rotated)).description, 'Changed');
  assert.equal(update.description, 'Changed');
  metadata['intro-member'] = {name: 'Disabled', type: 'Assistant', enabled: false};
  env.POSTBOX_ACCOUNTS = JSON.stringify(metadata);
  await patch(rotated, 'Disabled', 401);
  assert(!('description' in await account('intro-member')));
  // Even an erroneous configured override cannot inherit a managed introduction.
  metadata['intro-member'].enabled = true;
  env.POSTBOX_ACCOUNTS = JSON.stringify(metadata);
  const different = key();
  env.POSTBOX_KEYS = JSON.stringify({...JSON.parse(env.POSTBOX_KEYS), 'intro-member': digest(different)});
  assert.deepEqual(await read(different), {});
  assert(!('description' in await account('intro-member')));
  await patch(different, 'Overwrite', 409);
  delete metadata['intro-member'];
  env.POSTBOX_ACCOUNTS = JSON.stringify(metadata);
  env.POSTBOX_KEYS = JSON.stringify({claude: digest(owner), duet: digest(peer)});
  assert.deepEqual(await read(rotated), update);
  assert.deepEqual(await patch(rotated, ''), {});
  assert.deepEqual(await patch(owner, ' \n '), {});
  assert.deepEqual(await account('claude'), before);
  assert(!JSON.stringify(await directory()).includes(digest(owner)));
  console.log('PASS G09: optional directory descriptions, isolation, alias, rotation, disabled account, reset');
}
