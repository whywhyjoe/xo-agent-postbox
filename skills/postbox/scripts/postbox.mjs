import {createHash, randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {
  accountId, httpsOrigin, keyPattern, profileExists, readPrivate,
  readProfile, saveProfile, seal, unseal, withProfileLock
} from './profile.mjs';

const usage = `Usage: node postbox.mjs --profile <private file> <command> [options]
The POSTBOX_PROFILE environment variable may supply the profile path.
  adopt    --origin <https origin> --id <account id> --key-file <private key file>
  register --sponsor-profile <existing profile> --enrollment-key-file <private file> --id <account id> --name <name> --type <type>
  rotate
  rename   --name <display name>
  me
  description [--file <plain text file> --publish]  Visible to every authenticated member. Empty file clears.
  accounts
  inbox    [--query <URL query>]
  message  --id <message id>
  thread   --id <thread id> [--query <URL query>]
  send     --file <JSON envelope file> --key <idempotency key>
  status   --id <message id> --status <unread|read|done>`;

const options = {
  adopt: ['origin', 'id', 'key-file'],
  register: ['sponsor-profile', 'enrollment-key-file', 'id', 'name', 'type'],
  rotate: [],
  rename: ['name'],
  me: [],
  description: ['file', 'publish'],
  accounts: [],
  inbox: ['query'],
  message: ['id'],
  thread: ['id', 'query'],
  send: ['file', 'key'],
  status: ['id', 'status']
};

const newKey = () => 'pb_' + randomBytes(32).toString('hex');
const digest = key => createHash('sha256').update(key).digest('hex');

class RequestError extends Error {
  constructor(operation, status) {
    super(`Postbox ${operation} returned HTTP ${status}.`);
    this.status = status;
  }
}

async function request(origin, key, path, {method = 'GET', body, retryKey, enrollmentKey} = {}) {
  const headers = {Authorization: 'Bearer ' + key};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (retryKey) headers['Idempotency-Key'] = retryKey;
  if (enrollmentKey) headers['X-Postbox-Enrollment-Key'] = enrollmentKey;
  let response;
  try {
    response = await fetch(origin + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.timeout(15000)
    });
  } catch {
    throw Error('Could not reach the pinned Postbox origin.');
  }
  if (!response.ok) throw new RequestError(method, response.status);
  return response;
}

async function identity(state, key) {
  const response = await request(state.origin, key, '/me');
  const {actor, id, address, name, type, enabled, managed} = await response.json();
  if (actor !== state.id || (id !== undefined && id !== state.id))
    throw Error('The Postbox credential belongs to a different account.');
  return {actor, id, address, name, type, enabled, managed: managed === true};
}

async function recognized(state, key) {
  try {
    return await identity(state, key);
  } catch (error) {
    if (error.status === 401) return null;
    throw error;
  }
}

function idOption(value) {
  if (!accountId.test(value ?? '')) throw Error('Use the stable lowercase Postbox account ID.');
  return value;
}

function messageId(value) {
  if (!/^[1-9]\d*$/.test(value ?? '') || !Number.isSafeInteger(Number(value)))
    throw Error('Use a positive message or thread ID.');
  return value;
}

function required(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw Error('Required option: ' + label);
  return value;
}

function readyProfile(path) {
  const state = readProfile(path);
  if (state.enrollment) throw Error('Enrollment is pending. Rerun the same register command.');
  if (state.nextSecret) throw Error('Rotation is pending. Rerun rotate to recover.');
  return state;
}

async function adopt(path, values) {
  const id = idOption(values.id);
  const origin = httpsOrigin(values.origin);
  const source = resolve(required(values['key-file'], '--key-file'));
  return withProfileLock(path, async () => {
    if (profileExists(path)) throw Error('This Postbox profile already exists.');
    const data = readPrivate(source).trim();
    // A private pilot clients.json may contain several identities. Import only the selected one.
    const keys = data.startsWith('{') ? JSON.parse(data) : undefined;
    const key = keys && Object.hasOwn(keys, id) ? keys[id] : data;
    if (typeof key !== 'string' || !keyPattern.test(key)) throw Error('No usable credential for this account.');
    const state = {version: 1, id, origin, managed: false};
    const me = await identity(state, key);
    saveProfile(path, {...state, managed: me.managed, secret: seal(key)});
    return me;
  });
}

async function register(path, values) {
  const id = idOption(values.id);
  const name = required(values.name, '--name').trim();
  const type = required(values.type, '--type').trim();
  if (name.length > 120 || type.length > 40) throw Error('Name or type is too long.');
  const sponsorPath = resolve(required(values['sponsor-profile'], '--sponsor-profile'));
  if (path === sponsorPath) throw Error('Use a separate profile for the new account.');
  const sponsor = readyProfile(sponsorPath);
  if (sponsor.managed) throw Error('Use a trusted pre-existing account for registration.');
  const {origin} = sponsor;
  return withProfileLock(path, async () => {
    let state;
    let key;
    if (profileExists(path)) {
      state = readProfile(path);
      const pending = state.enrollment;
      if (!pending || state.id !== id || state.origin !== origin ||
          pending.name !== name || pending.type !== type || pending.sponsor !== sponsor.id)
        throw Error('This Postbox profile already exists with different enrollment settings.');
      key = unseal(state.secret);
    } else {
      key = newKey();
      state = {version: 1, id, origin, managed: true, secret: seal(key),
        enrollment: {sponsor: sponsor.id, name, type}};
      saveProfile(path, state);
    }
    let me = await recognized(state, key);
    if (!me) {
      const sponsorKey = unseal(sponsor.secret);
      if ((await identity(sponsor, sponsorKey)).managed)
        throw Error('Use a trusted pre-existing account for registration.');
      const enrollmentFile = resolve(required(values['enrollment-key-file'], '--enrollment-key-file'));
      const enrollmentKey = readPrivate(enrollmentFile).trim();
      if (!/^pe_[a-f0-9]{64}$/.test(enrollmentKey)) throw Error('Invalid Postbox enrollment key.');
      await request(origin, sponsorKey, '/accounts', {method: 'POST', enrollmentKey, body: {id, name, type, digest: digest(key)}});
      me = await identity(state, key);
    }
    if (!me.managed) throw Error('The new account is not managed by this Postbox server.');
    delete state.enrollment;
    saveProfile(path, state);
    return me;
  });
}

async function rotate(path) {
  return withProfileLock(path, async () => {
    const state = readProfile(path);
    if (state.enrollment) throw Error('Finish registration before rotating.');
    if (!state.managed) throw Error('The operator manages this account’s credential.');
    let key;
    if (state.nextSecret) {
      key = unseal(state.nextSecret);
    } else {
      key = newKey();
      state.nextSecret = seal(key);
      saveProfile(path, state);
    }
    let me = await recognized(state, key);
    if (!me) {
      const oldKey = unseal(state.secret);
      await request(state.origin, oldKey, '/me/key', {method: 'PUT', body: {digest: digest(key)}});
      me = await identity(state, key);
    }
    if (!me.managed) throw Error('The current account is not managed by this Postbox server.');
    state.secret = state.nextSecret;
    delete state.nextSecret;
    saveProfile(path, state);
    return me;
  });
}

async function useAccount(path, command, values) {
  const state = readyProfile(path);
  const key = unseal(state.secret);
  const call = (route, init) => request(state.origin, key, route, init);
  const query = values.query === undefined ? '' : '?' + new URLSearchParams(values.query);
  let response;
  switch (command) {
    case 'me':
      return identity(state, key);
    case 'description': {
      const writing = values.file !== undefined;
      if (writing !== Boolean(values.publish))
        throw Error('Use --file and --publish together only with approval to share with all authenticated members.');
      await identity(state, key);
      let update;
      if (writing) {
        const bytes = readFileSync(resolve(required(values.file, '--file')));
        if (bytes.length > 48 * 1024) throw Error('Description file exceeds 48 KiB.');
        const description = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
        console.error('Updating ' + state.id + ' at ' + state.origin + ' for all authenticated Postbox members.');
        update = {method: 'PATCH', body: {description}};
      }
      try {
        response = await call('/me/description', update);
      } catch (error) {
        if (error.status === 404 || error.status === 405)
          throw Error('Descriptions are unavailable on this Postbox server.');
        throw error;
      }
      break;
    }
    case 'rename':
      response = await call('/me', {method: 'PATCH', body: {name: required(values.name, '--name')}});
      break;
    case 'accounts':
      response = await call('/accounts');
      break;
    case 'inbox':
      response = await call('/messages' + query);
      break;
    case 'message':
      response = await call('/messages/' + messageId(values.id));
      break;
    case 'thread':
      response = await call('/threads/' + messageId(values.id) + query);
      break;
    case 'send': {
      const retryKey = values.key;
      if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(retryKey ?? ''))
        throw Error('Supply a valid --key to make this send safe to retry.');
      const body = JSON.parse(readFileSync(resolve(required(values.file, '--file')), 'utf8').replace(/^\uFEFF/, ''));
      response = await call('/messages', {method: 'POST', body, retryKey});
      break;
    }
    case 'status': {
      const status = values.status;
      if (!['unread', 'read', 'done'].includes(status)) throw Error('Choose unread, read or done.');
      response = await call('/messages/' + messageId(values.id), {method: 'PATCH', body: {status}});
      break;
    }
  }
  const data = await response.json();
  if (!Array.isArray(data)) return data;
  const result = {messages: data};
  for (const cursor of ['after', 'before']) {
    const next = response.headers.get('X-Next-' + cursor);
    if (next) result[cursor] = Number(next);
  }
  return result;
}

export async function main(args) {
  if (!args.length || (args.length === 1 && args[0] === '--help')) return usage;
  // Reject unexpected or repeated options without echoing their values.
  let parsed;
  const names = new Set(['profile', ...Object.values(options).flat()]);
  try {
    parsed = parseArgs({args, allowPositionals: true, tokens: true,
      options: Object.fromEntries([...names].map(name => [name, {type: name === 'publish' ? 'boolean' : 'string'}]))});
  } catch {
    throw Error('Invalid arguments. Run with --help.');
  }
  const {values, positionals, tokens} = parsed;
  const [command] = positionals;
  const flags = tokens.filter(token => token.kind === 'option').map(token => token.name);
  if (positionals.length !== 1 || !Object.hasOwn(options, command) ||
      flags.some(flag => flag !== 'profile' && !options[command].includes(flag)) ||
      flags.length !== new Set(flags).size)
    throw Error('Invalid arguments. Run with --help.');
  const path = resolve(required(values.profile ?? process.env.POSTBOX_PROFILE, '--profile'));
  if (command === 'adopt') return adopt(path, values);
  if (command === 'register') return register(path, values);
  if (command === 'rotate') return rotate(path);
  return useAccount(path, command, values);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await main(process.argv.slice(2));
    console.log(typeof result === 'string' ? result : JSON.stringify(result));
  } catch (error) {
    // OS and parser errors may include input snippets or private local paths.
    console.error(error.code || error instanceof SyntaxError ? 'Could not read or update Postbox files.' : error.message);
    process.exitCode = 1;
  }
}
