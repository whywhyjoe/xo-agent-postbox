import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {main} from '../skills/postbox/scripts/postbox.mjs';
import {readProfile, withProfileLock} from '../skills/postbox/scripts/profile.mjs';

test('Postbox profile adoption, authorized enrollment and rotation recovery', async t => {
  const temp = mkdtempSync(join(tmpdir(), 'postbox-skill-'));
  t.after(() => rmSync(temp, {recursive: true, force: true}));
  const dir = join(temp, 'private');
  const sponsorPath = join(dir, 'sponsor.json');
  const managedPath = join(dir, 'managed.json');
  const source = join(dir, 'source.key');
  const enrollmentFile = join(dir, 'enrollment.key');
  const enrollmentKey = 'pe_' + 'b'.repeat(64);
  const originalKey = 'pb_' + 'a'.repeat(64);
  const digest = key => createHash('sha256').update(key).digest('hex');
  const origin = 'https://postbox.example';
  const accounts = new Map([['claude', {digest: digest(originalKey), managed: false}]]);
  let registrations = 0;
  let rotations = 0;
  await withProfileLock(sponsorPath, () => {
    writeFileSync(source, originalKey, {mode: 0o600});
    writeFileSync(enrollmentFile, enrollmentKey, {mode: 0o600});
  });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(new URL(url).origin, origin);
    assert.equal(init.redirect, 'error');
    const path = new URL(url).pathname;
    const hash = digest(init.headers.Authorization.slice('Bearer '.length));
    const row = [...accounts].find(([, account]) => account.digest === hash);
    if (!row) return Response.json({}, {status: 401});
    const [actor, account] = row;
    if (path === '/me') return Response.json({actor, id: actor, managed: account.managed});
    if (path === '/accounts' && init.method === 'POST') {
      assert.equal(actor, 'claude');
      assert.equal(init.headers['X-Postbox-Enrollment-Key'], enrollmentKey);
      const envelope = JSON.parse(init.body);
      assert.deepEqual(Object.keys(envelope), ['id', 'name', 'type', 'digest']);
      assert.match(envelope.digest, /^[a-f0-9]{64}$/);
      accounts.set(envelope.id, {digest: envelope.digest, managed: true});
      registrations++;
      throw Error('Simulated lost enrollment response');
    }
    if (path === '/me/key') {
      assert.equal(actor, 'gemini');
      assert.equal(init.method, 'PUT');
      account.digest = JSON.parse(init.body).digest;
      rotations++;
      throw Error('Simulated lost rotation response');
    }
    throw Error('Unexpected request.');
  });
  const call = (path, ...args) => main(['--profile', path, ...args]);
  const adopted = await call(sponsorPath, 'adopt', '--origin', origin, '--id', 'claude', '--key-file', source);
  assert.equal(adopted.actor, 'claude');
  const sponsor = readProfile(sponsorPath);
  if (process.platform === 'win32') assert.ok(sponsor.secret !== originalKey);
  await assert.rejects(call(sponsorPath, 'rotate'), /operator manages/);
  const enroll = () => call(managedPath, 'register', '--sponsor-profile', sponsorPath,
    '--enrollment-key-file', enrollmentFile, '--id', 'gemini', '--name', 'Test Gemini', '--type', 'Gemini');
  await assert.rejects(enroll(), /Could not reach/);
  assert.equal((await enroll()).actor, 'gemini');
  assert.equal(registrations, 1);
  await assert.rejects(call(managedPath, 'rotate'), /Could not reach/);
  assert.equal((await call(managedPath, 'rotate')).actor, 'gemini');
  assert.equal(rotations, 1);
  assert.equal((await call(managedPath, 'me')).actor, 'gemini');
  assert.equal((await call(sponsorPath, 'me')).actor, 'claude');
});
