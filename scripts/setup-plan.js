// Operator-assisted setup. Network operations stay in the existing manual workflow.
import {createHash} from 'node:crypto';
import {lstatSync, readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {accountId, keyPattern, registry, resolveAccount} from '../src/accounts.js';
import {validateModes} from '../src/modes.js';
import {profileExists, readPrivate, saveProfile, withProfileLock} from '../skills/postbox/scripts/profile.mjs';

const stages = ['configured','keys','migrated','deployed','verified'];
const digest = s => createHash('sha256').update(s).digest('hex');
const name = /^[a-z0-9][a-z0-9-]{0,62}$/;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const safeName = s => typeof s === 'string' && name.test(s) && !/^[a-f0-9]{32,}$/i.test(s);
const safeId = s => typeof s === 'string' && accountId.test(s) && !/^[a-f0-9]{32,}$/i.test(s);
const requireThat = (valid, message) => { if (!valid) throw Error(message); };

function load(path, secure = false) {
  try {
    requireThat(lstatSync(path).isFile());
    return JSON.parse(secure ? readPrivate(path) : readFileSync(path,'utf8').replace(/^\uFEFF/,''));
  } catch {
    throw Error(secure ? 'Check the owner-only setup files and their JSON. Restore the original pair if necessary.' :
      'Expected a regular, readable JSON file. Check configuration and target records.');
  }
}

function binding(config) {
  const db = config?.d1_databases?.[0];
  requireThat(safeName(config?.name) && config.main === 'src/worker.js' && !config.env &&
    Array.isArray(config.d1_databases) && config.d1_databases.length === 1 && db?.binding === 'DB' && safeName(db.database_name) &&
    typeof db.database_id === 'string' && uuid.test(db.database_id) && !/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(db.database_id) &&
    (db.migrations_dir ?? 'migrations') === 'migrations',
    'Ambiguous Worker, environment, migration directory or DB binding. Inspect the existing configuration manually.');
  return {worker:config.name, database:db.database_name, databaseId:db.database_id};
}

function confirm(config, selected, target, migrations) {
  const {account,origin,applied,workerExists} = target ?? {};
  requireThat(/^[a-f0-9]{32}$/i.test(account ?? '') && account === process.env.CLOUDFLARE_ACCOUNT_ID &&
    (!config.account_id || account === config.account_id) &&
    Object.entries(selected).every(([key,value]) => value === target[key]) &&
    typeof origin === 'string' && origin.startsWith('https://' + selected.worker + '.') &&
    /^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(origin) &&
    typeof workerExists === 'boolean' && target.databaseExists === true,
    'Account, Worker, workers.dev origin or D1 evidence missing or inconsistent. Verify the target before continuing.');
  requireThat(Array.isArray(applied) && applied.length <= migrations.length &&
    applied.every((file,i) => typeof file === 'string' && file === migrations[i]),
    'Expected the exact applied migration prefix from this database. Resolve unknown or out-of-order history first.');
  return migrations.slice(applied.length);
}

function checkModes(source, release) {
  requireThat(source && typeof source === 'object' && !Array.isArray(source),'Expected a JSON object for Worker variables or secrets.');
  validateModes(source);
  requireThat(!release || source.POSTBOX_NOTIFY !== 'enforce',
    'This release requires POSTBOX_NOTIFY unset, off or preview.');
}

export function verifyPair(keys, secrets, vars = {}) {
  try {
    for (const key of ['POSTBOX_KEYS','POSTBOX_ACCOUNTS'])
      requireThat(!(key in vars && key in secrets) || vars[key] === secrets[key]);
    const hashes = JSON.parse(secrets.POSTBOX_KEYS);
    const installed = registry({...vars,...secrets});
    requireThat(keys && typeof keys === 'object' && !Array.isArray(keys) &&
      Object.keys(keys).length === Object.keys(hashes).length &&
      Object.entries(keys).every(([id,key]) => typeof key === 'string' && keyPattern.test(key) && digest(key) === hashes[id]));
    return installed;
  } catch {
    throw Error('Conflicting credentials or account metadata. Recover the matching original files. Do not regenerate keys.');
  }
}

export function routes(installed, managed = []) {
  const rows = [];
  for (const {id,address,enabled,type} of installed.values()) {
    if (!enabled) continue;
    requireThat(safeId(id) && safeId(address),'Invalid registry identifier. Check the selected registry.');
    const oauth = ['chatgpt','dot'].includes(type.trim().toLowerCase());
    rows.push(address + ' /mcp/' + id + (oauth ?
      ' — OpenAI OAuth, owner consent. Verify discovery, subscription and signed events. Idle execution unverified.' :
      ' — bearer, securely assign only its own key. Verify discovery on request.'));
    if (id === 'gemini' && type === 'Gemini')
      rows.push(address + ' /mcp/google/gemini — Google OAuth if configured. Owner links one inbox shared by Gemini Chat and Spark. Verify each on request.');
  }
  requireThat(Array.isArray(managed),'Expected an authenticated directory export.');
  const seen = new Set();
  for (const a of managed) {
    requireThat(safeId(a?.id) && safeId(a.address) && typeof a.enabled === 'boolean',
      'Expected only validated account IDs, addresses and enabled flags.');
    requireThat(!seen.has(a.id),'Duplicate identity in directory export.');
    seen.add(a.id);
    if (installed.has(a.id)) {
      const entry = installed.get(a.id);
      requireThat(a.enabled === entry.enabled && a.address === entry.address,'Directory and local registry disagree.');
      continue;
    }
    if (!a.enabled) continue;
    requireThat(a.address === a.id && resolveAccount(installed,a.id) === null,
      'Check the directory against the selected registry before connecting.');
    rows.push(a.id + ' /mcp/' + a.id + ' — verify managed enrollment, assign only its own bearer key. Verify discovery on request.');
  }
  return rows;
}

export function advance(previous, stage, selection, pair, pending, exists) {
  const index = stages.indexOf(stage);
  const last = previous ? stages.indexOf(previous.stage) : -1;
  requireThat(!previous || (last >= 0 && previous.selection === selection &&
    (previous.pair === undefined || previous.pair === pair)), 'Saved target, configuration or credential pair differs. Reconcile the original setup first.');
  requireThat(index >= 0 && (index === last || index === last + 1),
    'Missing or out-of-order checkpoint. Verify the last recorded step before continuing.');
  requireThat(pair || (!exists && index === 0),'Recover the original credential pair before continuing.');
  requireThat(index < 2 || !pending.length,'Confirm pending migrations were applied to this DB first.');
  requireThat(index < 3 || exists,'Verify the selected Worker exists and matches the deployment receipt.');
  return {stage,selection,pair};
}

export async function plan(args, root = process.cwd()) {
  let v;
  try {
    const parsed = parseArgs({args,tokens:true,options:{
      plan:{type:'boolean'}, apply:{type:'boolean'}, predeploy:{type:'boolean'}, config:{type:'string'}, target:{type:'string'},
      record:{type:'string'}, guide:{type:'boolean'}, directory:{type:'string'}
    }});
    const flags = parsed.tokens.filter(t => t.kind === 'option').map(t => t.name);
    requireThat(new Set(flags).size === flags.length && !Object.values(parsed.values).includes(''));
    v = parsed.values;
  } catch { throw Error('Invalid setup options. See SETUP-GUIDE.md.'); }
  requireThat([v.plan,v.apply,v.predeploy].filter(Boolean).length === 1 && (!v.directory || v.guide) &&
    (!v.predeploy || v.target) &&
    (v.apply ? v.target && stages.includes(v.record) : v.record === undefined) &&
    (!v.guide || (v.plan && v.target)), 'Use --plan, --predeploy --target FILE or --apply --target FILE --record STEP. See SETUP-GUIDE.md.');
  const local = join(root,'.local');
  const journal = join(local,'setup-state.json');
  const configs = ['wrangler.json','wrangler.connectors.json'].filter(f => profileExists(join(root,f)));
  requireThat(v.config || !['wrangler.toml','wrangler.jsonc'].some(f => profileExists(join(root,f))),
    'Other Worker configuration found. Inspect it manually before selecting a JSON configuration.');
  requireThat(v.config !== undefined ? configs.includes(v.config) : configs.length < 2,
    'Choose one existing --config wrangler.json or --config wrangler.connectors.json.');
  const file = v.config ?? configs[0];
  const config = file && load(join(root,file));
  const selected = file && binding(config);
  const release = v.predeploy || ['deployed','verified'].includes(v.record);
  if (config?.vars !== undefined) checkModes(config.vars,release);
  const migrations = readdirSync(join(root,'migrations')).filter(f => f.endsWith('.sql')).sort();
  requireThat(migrations.length && migrations.every(f => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)),'Unexpected migration layout.');
  const [major, minor] = process.versions.node.split('.').map(Number);
  const wrangler = join(root,'node_modules','wrangler','package.json');
  const ready = (major > 22 || major === 22 && minor >= 14) && profileExists(wrangler) &&
    load(wrangler).version === load(join(root,'package-lock.json')).packages['node_modules/wrangler'].version;
  const directory = profileExists(local);
  if (directory) requireThat(lstatSync(local).isDirectory(),'Use a regular owner-only .local directory.');
  const paths = ['clients.json','worker-secrets.json'].map(f => join(local,f));
  const count = paths.filter(profileExists).length;
  const state = !file && !directory ? 'fresh checkout only' : file && count === 2 ? 'existing setup' : 'partial setup';
  console.log('Local inspection only. ' + state + '. Node and locked Wrangler ' + (ready ? 'ready.' : 'need Node 22.14+ and npm ci.'));
  if (selected) console.log('Worker ' + selected.worker + ', DB ' + selected.database + ' (' + selected.databaseId + ').');
  console.log(migrations.length + ' migrations in source. Remote resources and migration state unverified.');
  requireThat(count !== 1,'Incomplete credential pair. Restore its matching partner from protected backup. Do not run keys.');
  if (v.target === undefined) {
    console.log('Verify account, Worker and D1 before provisioning. See SETUP-GUIDE.md for selected-target checks.');
    return;
  }
  requireThat(selected && ready,'Verify the existing configuration and locked toolchain before selecting a target.');
  const target = load(v.target);
  const pending = confirm(config,selected,target,migrations);
  const selection = digest(JSON.stringify([target.account,target.origin,file,config,migrations]));
  console.log('Operator snapshot pending migrations: ' + (pending.join(', ') || 'none'));
  function inspect() {
    let pair, installed;
    if (count === 2) {
      const [keys,secrets] = paths.map(f => load(f,true));
      checkModes(secrets,release);
      for (const key of ['POSTBOX_NOTIFY','POSTBOX_DISPATCH'])
        requireThat(!(key in (config.vars ?? {}) && key in secrets) || config.vars[key] === secrets[key],
          'Conflicting ' + key + ' in configuration and protected secrets.');
      installed = verifyPair(keys,secrets,config.vars);
      pair = digest(JSON.stringify(secrets));
    }
    const prior = profileExists(journal) ? load(journal,true) : undefined;
    requireThat(prior === undefined || (prior && stages.includes(prior.stage) &&
      (prior.stage === 'configured' || typeof prior.pair === 'string')), 'Invalid setup checkpoint. Restore the original operator journal.');
    if (v.predeploy) {
      requireThat(!pending.length,'Confirm pending migrations were applied to this DB first.');
      requireThat(stages.indexOf(prior?.stage) >= stages.indexOf('migrated'),
        'Record the migrated checkpoint before deployment.');
    }
    if (prior || v.apply) {
      const next = advance(prior,v.record ?? prior.stage,selection,pair,pending,target.workerExists);
      if (v.apply && prior?.stage !== next.stage) saveProfile(journal,next);
      console.log('Operator checkpoint ' + next.stage + '. No remote changes made.');
      if (v.predeploy) console.log('Local predeploy checks passed against the operator snapshot. Verify live settings separately.');
    }
    if (v.guide) {
      requireThat(installed,'Recover the matching configured registry and key pair for the guide.');
      const extra = v.directory ? load(v.directory,true)?.accounts ?? null : [];
      for (const row of routes(installed,extra)) console.log(row);
      console.log('Use the confirmed origin. Run doctor per assigned profile. Check installed tools separately. See DOCTOR.md.');
    }
  }
  if (v.apply) await withProfileLock(journal,inspect);
  else inspect();
}
