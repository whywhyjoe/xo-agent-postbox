import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {main} from '../skills/postbox/scripts/postbox.mjs';
import {saveProfile, seal, withProfileLock} from '../skills/postbox/scripts/profile.mjs';

test('G04 G09 CLI requires intentional publication and stays on the selected identity', async t => {
  const temp = mkdtempSync(join(tmpdir(), 'postbox-intro-'));
  t.after(() => rmSync(temp, {recursive: true, force: true}));
  const profile = join(temp, 'private', 'client.json');
  const file = join(temp, 'intro.txt');
  writeFileSync(file, 'Ask about calendar constraints.');
  const origin = 'https://postbox.invalid';
  await withProfileLock(profile, () => saveProfile(profile,
    {version: 1, id: 'claude', origin, managed: false, secret: seal('pb_' + '9'.repeat(64))}));
  let actor = 'claude', legacy = false, published = {}, writes = 0;
  const notice = t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.redirect, 'error');
    if (url === origin + '/me') return Response.json({actor});
    if (url === origin + '/messages') return Response.json([]);
    assert.equal(url, origin + '/me/description');
    if (legacy) return Response.json({}, {status: 404});
    if (init.method === 'PATCH') {
      assert.match(notice.mock.calls.at(-1).arguments[0], /all authenticated Postbox members/);
      writes++;
      published = JSON.parse(init.body);
    }
    return Response.json(published);
  });
  const call = (...args) => main(['--profile', profile, ...args]);
  const publish = () => call('description', '--file', file, '--publish');
  await assert.rejects(call('description', '--file', file), /--publish/);
  assert.equal(writes, 0);
  assert.deepEqual(await publish(), {description: 'Ask about calendar constraints.'});
  assert.deepEqual(await call('description'), published);
  actor = 'duet';
  await assert.rejects(publish(), /different account/);
  actor = 'claude';
  legacy = true;
  await assert.rejects(call('description'), /unavailable/);
  assert.deepEqual(await call('inbox'), {messages: []});
  assert.equal(writes, 1);
});
