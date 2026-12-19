import {challenge, grantFor, hex, json, query, random, readOAuthForm, sha, unique} from './auth.js';
import {keyPattern, registry} from './accounts.js';

export const googleMcpPath = '/mcp/google/gemini';
const actor = 'gemini';
const clientId = 'postbox-gemini-google';
const issuerPath = '/google';
const resourceMetadata = '/.well-known/oauth-protected-resource' + googleMcpPath;
const oauthMetadata = '/.well-known/oauth-authorization-server';
const authorizePath = issuerPath + '/authorize';
const tokenPath = issuerPath + '/token';
const revokePath = issuerPath + '/revoke';
const cookie = '__Host-postbox-google';
const scope = 'postbox';
const tokenPattern = /^[a-f0-9]{64}$/;
const expiresIn = 3600;
const grantLifetime = 90 * 86400000;
const invalid = (error = 'invalid_request') => json({error}, 400);

export const googleOAuthPath = path => [resourceMetadata, oauthMetadata + issuerPath,
  issuerPath + oauthMetadata, authorizePath, tokenPath, revokePath].includes(path);

function configuration(env) {
  const secret = env.POSTBOX_GOOGLE_CLIENT_SECRET;
  if (!tokenPattern.test(secret ?? '')) return null;
  const account = registry(env).get(actor);
  return account?.enabled && account.type === 'Gemini' ? {secret, digest: account.digest} : null;
}

const version = config => hex(JSON.stringify(['postbox:google', clientId, config.digest, config.secret]));

// Developer Mode generates a callback path per connection. Accept only Google's
// published production and Developer Mode callback hosts, and bind the exact URI to the code.
function callback(value) {
  return /^https:\/\/oauth-redirect(?:-sandbox)?\.googleusercontent\.com\/[ra]\/[A-Za-z0-9._~-]{1,512}$/.test(value ?? '')
    && new URL(value).href === value ? value : null;
}

const codeBinding = (pkce, redirect) => hex(JSON.stringify([pkce, redirect]));
const validScope = value => !value || value.split(' ').every(entry => entry === scope || entry === 'offline_access');

function requestedResource(form, resource) {
  return !form.has('resource') || form.get('resource') === resource;
}

const htmlAttribute = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');

function continueToGoogle(redirect, state, params) {
  const url = new URL(redirect);
  url.search = new URLSearchParams({...params, state}).toString();
  const heading = params.code ? 'Postbox access approved' : 'Postbox access cancelled';
  // End the password form submission here, then return to Google as a separate navigation.
  return new Response(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${heading}</title><main><h1>${heading}</h1><p><a href="${htmlAttribute(url.href)}" rel="noreferrer">Continue to Gemini</a></p></main></html>`,
    {headers: {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      'Set-Cookie': `${cookie}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`
    }});
}

function retryConsent(url, heading, status) {
  const retry = htmlAttribute(authorizePath + '?' + url.searchParams.toString());
  return new Response(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${heading}</title><main><h1>${heading}</h1><p><a href="${retry}">Open a fresh Postbox consent form</a></p></main></html>`,
    {status, headers: {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    }});
}

async function consent(req, env, url, config, subject) {
  const p = url.searchParams;
  const resource = url.origin + googleMcpPath;
  const redirect = callback(p.get('redirect_uri'));
  const state = p.get('state');
  const pkce = p.get('code_challenge');
  if (!unique(p) || !redirect || !requestedResource(p, resource) || !state || state.length > 2048
      || p.get('client_id') !== clientId || p.get('response_type') !== 'code'
      || p.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(pkce ?? '')) return invalid();
  if (!validScope(p.get('scope'))) return invalid('invalid_scope');

  if (req.method === 'GET') {
    const nonce = random();
    const csrf = await hex(nonce + url.search);
    return new Response(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link Gemini to Postbox</title>
    <style>body{font:17px/1.55 system-ui;color:#162d28;background:#f8f6f0}main{max-width:430px;margin:8vh auto;padding:20px}input,button{box-sizing:border-box;padding:12px;font:inherit}input{width:100%;margin:8px 0 16px}</style>
    <main><h1>Connect Gemini to Postbox</h1><p>Allow Google Gemini to read, send and update mail in the private <b>gemini</b> inbox. You can disconnect the app or rotate this inbox’s key to revoke access.</p>
    <form method="post"><input type="hidden" name="csrf" value="${csrf}"><label>Gemini Postbox inbox key<input name="key" type="password" required autocomplete="off" maxlength="515"></label>
    <button value="yes" name="allow">Allow access</button> <button name="allow" value="no" formnovalidate>Cancel</button></form>
    <p>Your inbox key stays with Postbox.</p></main></html>`, {headers: {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'strict-origin',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'Set-Cookie': `${cookie}=${nonce}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600`
    }});
  }

  const form = await readOAuthForm(req);
  const nonce = req.headers.get('Cookie')?.match(/(?:^|;\s*)__Host-postbox-google=([a-f0-9]{64})(?:;|$)/)?.[1];
  if (!form || !nonce || req.headers.get('Origin') !== url.origin || form.get('csrf') !== await hex(nonce + url.search)) {
    return retryConsent(url, 'This Postbox consent form is no longer valid', 400);
  }
  if (form.get('allow') === 'no') return continueToGoogle(redirect, state, {error: 'access_denied'});
  if (form.get('allow') !== 'yes') return invalid();
  const key = form.get('key') ?? '';
  if (!keyPattern.test(key) || await hex(key) !== config.digest) return retryConsent(url, 'Wrong key for the Gemini inbox', 403);
  const code = random();
  await query(env, 'INSERT INTO pb_codes VALUES(?,?,?,?,?,?)', await hex(code), actor, subject, resource,
    await codeBinding(pkce, redirect), Date.now() + 120000).run();
  return continueToGoogle(redirect, state, {code});
}

async function authenticatedClient(req, form, config) {
  let id = form.get('client_id');
  let secret = form.get('client_secret');
  const auth = req.headers.get('Authorization');
  if (auth !== null) {
    const basic = auth.match(/^Basic ([A-Za-z0-9+/=]{1,512})$/i)?.[1];
    if (!basic || form.has('client_id') || form.has('client_secret')) return false;
    let credentials;
    try { credentials = atob(basic); }
    catch { return false; }
    [id, secret] = credentials.split(':', 2);
    if (credentials !== `${id}:${secret}`) return false;
  }
  if (id !== clientId || !tokenPattern.test(secret ?? '')) return false;
  const supplied = await sha(secret);
  const expected = await sha(config.secret);
  let mismatch = 0;
  for (let i = 0; i < expected.length; i++) mismatch |= supplied[i] ^ expected[i];
  return mismatch === 0;
}

async function exchange(env, p, subject, resource) {
  if (!requestedResource(p, resource)) return invalid('invalid_target');
  if (!validScope(p.get('scope'))) return invalid('invalid_scope');
  const now = Date.now();
  const access = random();
  const accessHash = await hex(access);
  const accessUntil = now + expiresIn * 1000;
  let refresh;
  if (p.get('grant_type') === 'authorization_code') {
    const code = p.get('code');
    const verifier = p.get('code_verifier');
    const redirect = callback(p.get('redirect_uri'));
    if (!redirect || !tokenPattern.test(code ?? '') || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier ?? '')) return invalid('invalid_grant');
    refresh = random();
    const codeHash = await hex(code);
    const grantId = random();
    const binding = await codeBinding(await challenge(verifier), redirect);
    const [written] = await env.DB.batch([
      query(env, `INSERT INTO pb_grants SELECT ?,actor,key_id,resource,?,?,?,? FROM pb_codes
        WHERE digest=? AND actor=? AND key_id=? AND resource=? AND challenge=? AND expires>? RETURNING id`,
        grantId, accessHash, await hex(refresh), accessUntil, now + grantLifetime, codeHash, actor, subject, resource, binding, now),
      query(env, 'DELETE FROM pb_codes WHERE digest=? AND EXISTS (SELECT 1 FROM pb_grants WHERE id=?)', codeHash, grantId)
    ]);
    if (!written.results.length) return invalid('invalid_grant');
  } else if (p.get('grant_type') === 'refresh_token') {
    refresh = p.get('refresh_token');
    if (!tokenPattern.test(refresh ?? '')) return invalid('invalid_grant');
    // Persistent Linking requires Google to retain the original refresh token.
    const renewed = await query(env, `UPDATE pb_grants SET access=?,access_until=?,expires=?
      WHERE refresh=? AND actor=? AND key_id=? AND resource=? AND expires>CAST(unixepoch('subsec')*1000 AS INTEGER) RETURNING id`,
      accessHash, accessUntil, now + grantLifetime, await hex(refresh), actor, subject, resource).first();
    if (!renewed) return invalid('invalid_grant');
  } else return invalid('unsupported_grant_type');
  return json({access_token: access, refresh_token: refresh, token_type: 'Bearer', expires_in: expiresIn, scope}, 200, {'Pragma': 'no-cache'});
}

export async function googleOAuth(req, env, url) {
  const config = configuration(env);
  if (!config) return json({error: 'not_found'}, 404);
  const path = url.pathname;
  const issuer = url.origin + issuerPath;
  const resource = url.origin + googleMcpPath;
  if (req.method === 'GET' && path === resourceMetadata) return json({resource, authorization_servers: [issuer],
    scopes_supported: [scope], bearer_methods_supported: ['header'], resource_name: 'Postbox'});
  if (req.method === 'GET' && [oauthMetadata + issuerPath, issuerPath + oauthMetadata].includes(path)) return json({
    issuer, authorization_endpoint: url.origin + authorizePath, token_endpoint: url.origin + tokenPath,
    revocation_endpoint: url.origin + revokePath, response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
    scopes_supported: [scope], token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
    revocation_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post']
  });
  const subject = await version(config);
  if (path === authorizePath) return consent(req, env, url, config, subject);
  if (path !== tokenPath && path !== revokePath) return json({error: 'not_found'}, 404);
  const p = await readOAuthForm(req);
  if (!p) return invalid();
  if (!await authenticatedClient(req, p, config)) return json({error: 'invalid_client'}, 401, {'WWW-Authenticate': 'Basic realm="Postbox"'});
  if (path === revokePath) {
    const token = p.get('token');
    if (!token) return invalid();
    if (tokenPattern.test(token)) {
      const digest = await hex(token);
      await query(env, 'DELETE FROM pb_grants WHERE actor=? AND key_id=? AND resource=? AND (access=? OR refresh=?)',
        actor, subject, resource, digest, digest).run();
    }
    return json({});
  }
  return exchange(env, p, subject, resource);
}

export function googleUnauthorized(origin) {
  return json({error: 'unauthorized'}, 401, {'WWW-Authenticate': `Bearer resource_metadata="${origin + resourceMetadata}", scope="${scope}"`});
}

export async function googleGrant(req, env) {
  const config = configuration(env);
  return config ? grantFor(req, env, actor, () => version(config)) : null;
}
