import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import worker from '../src/worker.js';

export async function verifyGoogleOAuth(DB) {
  const origin = 'https://postbox.invalid';
  const resource = '/mcp/google/gemini';
  const clientId = 'postbox-gemini-google';
  const redirect = 'https://oauth-redirect.googleusercontent.com/r/postbox-test';
  const secret = randomBytes(32).toString('hex');
  const key = 'pb_' + randomBytes(32).toString('hex');
  const senderKey = 'pb_' + randomBytes(32).toString('hex');
  const hash = (v, encoding = 'hex') => createHash('sha256').update(v).digest(encoding);
  const env = {DB, POSTBOX_ACCOUNTS: JSON.stringify({gemini: {name: 'Gemini', type: 'Gemini'}}),
    POSTBOX_KEYS: JSON.stringify({gemini: hash(key), claude: hash(senderKey)})};
  const call = (path, init) => worker.fetch(new Request(origin + path, init), env);
  const form = (path, fields, headers) => call(path, {method: 'POST', body: new URLSearchParams(fields), headers});
  const rpc = (path, token, method = 'initialize', params) => call(path, {method: 'POST',
    headers: {'Content-Type': 'application/json', ...(token ? {Authorization: 'Bearer ' + token} : {})},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})});
  const metadataPath = '/.well-known/oauth-protected-resource' + resource;
  assert.equal((await call(metadataPath)).status, 404);
  env.POSTBOX_GOOGLE_CLIENT_SECRET = secret;
  const challengeResponse = await rpc(resource);
  assert.equal(challengeResponse.status, 401);
  assert.match(challengeResponse.headers.get('WWW-Authenticate'), /resource_metadata=".*\/mcp\/google\/gemini"/);
  const metadata = await (await call(metadataPath)).json();
  assert.deepEqual(metadata.authorization_servers, [origin + '/google']);
  assert.equal(metadata.resource, origin + resource);
  const issuerPaths = ['/google/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server/google'];
  for (const path of issuerPaths) {
    const issuer = await (await call(path)).json();
    assert.equal(issuer.issuer, origin + '/google');
    assert.deepEqual(issuer.code_challenge_methods_supported, ['S256']);
  }

  const verifier = randomBytes(32).toString('base64url');
  const authParams = new URLSearchParams({client_id: clientId, state: 'state-fixture', redirect_uri: redirect,
    response_type: 'code', code_challenge_method: 'S256', code_challenge: hash(verifier, 'base64url'), resource: origin + resource});
  const authPath = '/google/authorize?' + authParams;
  const consent = await call(authPath);
  assert.equal(consent.status, 200);
  const csrf = (await consent.text()).match(/name="csrf" value="([a-f0-9]+)"/)[1];
  const consentHeaders = {Origin: origin, Cookie: consent.headers.get('Set-Cookie').split(';')[0]};
  const callbackLink = async response => {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
    const html = await response.text();
    assert.match(html, /Continue to Gemini/);
    return new URL(html.match(/<a href="([^"]+)" rel="noreferrer">/)[1].replaceAll('&amp;', '&'));
  };
  const expired = await form(authPath, {csrf, allow: 'yes', key}, {Origin: origin});
  assert.equal(expired.status, 400);
  assert.match(await expired.text(), /Open a fresh Postbox consent form/);
  const wrongKey = await form(authPath, {csrf, allow: 'yes', key: 'not-the-inbox-key'}, consentHeaders);
  assert.equal(wrongKey.status, 403);
  assert.match(await wrongKey.text(), /Wrong key for the Gemini inbox/);
  const cancelled = await form(authPath, {csrf, allow: 'no'}, consentHeaders);
  assert.equal((await callbackLink(cancelled)).searchParams.get('error'), 'access_denied');
  const approved = await form(authPath, {csrf, allow: 'yes', key}, consentHeaders);
  const returned = await callbackLink(approved);
  assert.equal(returned.origin + returned.pathname, redirect);
  assert.equal(returned.searchParams.get('state'), 'state-fixture');

  const exchange = {grant_type: 'authorization_code', redirect_uri: redirect, code: returned.searchParams.get('code'), code_verifier: verifier};
  const client = {client_id: clientId, client_secret: secret};
  assert.equal((await form('/google/token', {...exchange, client_id: clientId})).status, 401);
  const changedCallback = await form('/google/token', {...exchange, ...client, redirect_uri: redirect + '-other'});
  assert.equal((await changedCallback.json()).error, 'invalid_grant');
  const tokenResponse = await form('/google/token', {...exchange, ...client});
  assert.equal(tokenResponse.status, 200);
  const tokens = await tokenResponse.json();
  assert.equal((await form('/google/token', {...exchange, ...client})).status, 400);
  assert.equal((await rpc('/mcp/gemini', key)).status, 200);
  assert.equal((await rpc(resource, key)).status, 401);
  assert.equal((await rpc('/mcp/gemini', tokens.access_token)).status, 401);
  const tools = await (await rpc(resource, tokens.access_token, 'tools/list')).json();
  assert.deepEqual(tools.result.tools.map(t => t.name), ['accounts', 'inbox', 'send', 'set_status']);

  const note = await call('/messages', {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + senderKey},
    body: JSON.stringify({to: 'gemini', subject: 'Google OAuth fixture', body: 'Please reply in this thread.'})});
  assert.equal(note.status, 201);
  const {id} = await note.json();
  const tool = async (name, args) => {
    const response = await rpc(resource, tokens.access_token, 'tools/call', {name, arguments: args});
    const {result, error} = await response.json();
    assert.equal(error, undefined, error?.message);
    assert.equal(result.isError, false);
    return JSON.parse(result.content[0].text);
  };
  const read = await tool('inbox', {thread: id});
  assert.equal(read.messages[0].body, 'Please reply in this thread.');
  const reply = await tool('send', {key: 'google-oauth-fixture-reply', to: 'claude', replyTo: id, body: 'Gemini OAuth fixture reply.'});
  assert.equal(reply.thread, id);

  const basic = {Authorization: 'Basic ' + Buffer.from(clientId + ':' + secret).toString('base64')};
  const refresh = await form('/google/token', {grant_type: 'refresh_token', refresh_token: tokens.refresh_token}, basic);
  assert.equal(refresh.status, 200);
  const renewed = await refresh.json();
  assert.equal(renewed.refresh_token, tokens.refresh_token);
  assert.equal((await rpc(resource, renewed.access_token)).status, 200);
  const revoke = await form('/google/revoke', {token: renewed.refresh_token}, basic);
  assert.equal(revoke.status, 200);
  assert.equal((await rpc(resource, renewed.access_token)).status, 401);
}
