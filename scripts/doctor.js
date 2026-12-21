import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {accountId, readProfile, unseal} from '../skills/postbox/scripts/profile.mjs';
import {catalogChecks, deliveryChecks, fixture, skillCheck, targetCheck} from './doctor-inspect.js';

const omitted = {status:'OMITTED', detail:'not selected'};
const fail = detail => ({status:'FAIL', detail});
const pass = detail => ({status:'PASS', detail});
const usage = 'Select --fixture stale|repaired, --profile PATH, or sanitized --server, --installed, --directory, --skill or --delivery files. See DOCTOR.md.';

function file(path, json = true) {
  try {
    const text = readFileSync(path, 'utf8');
    return json ? JSON.parse(text) : text;
  } catch { return undefined; }
}

async function discover(post, actor) {
  const init = await post('initialize', {protocolVersion:'2025-11-25', capabilities:{}, clientInfo:{name:'doctor',version:'1'}});
  if (init.serverInfo?.name !== 'postbox-' + actor) throw Error('identity');
  await post('notifications/initialized');
  const tools = [], seen = new Set();
  let cursor;
  do {
    const page = await post('tools/list', cursor ? {cursor} : {});
    if (!Array.isArray(page.tools)) throw Error('catalog');
    tools.push(...page.tools);
    cursor = page.nextCursor;
    if (cursor == null) return {tools};
    if (!cursor || typeof cursor !== 'string' || seen.has(cursor) || seen.size >= 15) throw Error('pagination');
    seen.add(cursor);
  } while (true);
}

// The CLI supplies only a verified local profile. Mail and manifest content never select an origin.
export async function probe(profile, key, {actor, mcp}, request = fetch) {
  const {origin, id} = profile;
  const checks = {};
  if (actor && actor !== id) return {checks:{identity:fail('wrong profile selected'),
    service:{status:'UNKNOWN',detail:'not contacted'}}};
  let seq = 0;
  async function get(path, rpc) {
    const headers = {};
    if (path !== '/health') headers.Authorization = 'Bearer ' + key;
    if (rpc) headers['Content-Type'] = 'application/json';
    const r = await request(origin + path, {headers, redirect:'error', signal:AbortSignal.timeout(8000),
      method:rpc ? 'POST' : 'GET', body:JSON.stringify(rpc)});
    if (!r.ok) throw Error([401,403].includes(r.status) ? 'authentication failed' :
      r.status >= 500 ? 'storage or configuration failure' : 'resource unavailable');
    if (rpc && !rpc.id) return;
    const data = await r.json();
    if (rpc && (data?.id !== rpc.id || !data.result)) throw Error('MCP protocol mismatch');
    return rpc ? data.result : data;
  }
  const post = (method, params = {}) => get('/mcp/' + id, {jsonrpc:'2.0',method,params,
    ...(method !== 'notifications/initialized' && {id:++seq})});
  let directory, server, layer = 'service';
  try {
    if ((await get('/health')).ok !== true) throw Error('invalid health response');
    checks.service = pass('HTTPS liveness only');
    layer = 'identity';
    const me = await get('/me');
    if (me.actor !== id || (me.id !== undefined && me.id !== id)) throw Error('wrong authenticated identity');
    checks.identity = pass('profile matches authenticated actor');
    layer = 'directory';
    const data = await get('/accounts');
    if (!Array.isArray(data.accounts)) throw Error('directory response invalid');
    directory = data;
    checks.directory = pass('authenticated directory available');
    if (mcp) {
      layer = 'discovery';
      server = await discover(post, id);
      checks.discovery = pass('authenticated actor and complete tool listing');
    }
  } catch (e) {
    // Do not print response bodies, request errors, headers, profile values or URLs.
    const safe = ['authentication failed','storage or configuration failure','resource unavailable',
      'MCP protocol mismatch','invalid health response','wrong authenticated identity','directory response invalid'];
    checks[layer] = fail(safe.includes(e.message) ? e.message : e.message === 'identity' ?
      'wrong MCP resource' : layer === 'discovery' ? 'incomplete MCP discovery' : 'unreachable or invalid response');
  }
  return {checks,directory,server};
}

export async function diagnose(args) {
  const flags = ['fixture','profile','actor','target','target-id','installed','server','directory','skill','delivery'];
  const {values:v,tokens} = parseArgs({args,tokens:true,options:{
    ...Object.fromEntries(flags.map(k => [k,{type:'string'}])),mcp:{type:'boolean'},json:{type:'boolean'}
  }});
  const synthetic = v.fixture !== undefined;
  const names=tokens.filter(t=>t.kind==='option').map(t=>t.name);
  if(names.length!==new Set(names).size)throw Error('Select each input only once.');
  if (flags.some(k => v[k] === '') || [v.target,v.actor,v['target-id']].some(x => x !== undefined && !accountId.test(x)) ||
      (synthetic && (!['stale','repaired'].includes(v.fixture) || Object.keys(v).some(k => !['fixture','json'].includes(k)))) ||
      (v.profile && v.directory) || (v.mcp && (!v.profile || v.server)) || (v.actor && !v.profile) ||
      (!synthetic && !v.profile && !v.installed && !v.server && !v.skill && !v.delivery && !v.directory) ||
      ((v.target || v['target-id']) && !v.profile && !v.directory && !v.installed && !v.server)) throw Error();
  const address = v.target ?? v['target-id'] ?? 'gemini';
  const checks = Object.fromEntries(['service','identity','directory','target','discovery','server','installed','skill','delivery'].map(k => [k,omitted]));
  let directory, server, installed, skill, delivery;
  if (synthetic) {
    const stale = v.fixture === 'stale';
    directory = [{id:'gemini',address:'gemini',enabled:true}];
    server = fixture(false);
    installed = fixture(stale);
    skill = stale ? 'Only four peers are available.' : 'Use assigned identity, accounts and replyTo.';
    delivery = {grant:'valid',subscription:'valid',callback:'accepted',execution:stale ? 'unknown' : 'tested'};
    checks.directory = pass('synthetic directory');
  } else {
    if (v.profile) {
      try {
        const p = readProfile(v.profile);
        const result = await probe(p, unseal(p.secret), v);
        Object.assign(checks, result.checks);
        ({directory,server} = result);
      } catch {
        checks.service = {status:'UNKNOWN', detail:'profile unavailable or invalid'};
      }
      for (const k of ['identity','directory',...(v.mcp ? ['discovery'] : [])])
        if (checks[k] === omitted) checks[k] = {status:'UNKNOWN', detail:'blocked by preceding check'};
    }
    if (v.directory) {
      directory = file(v.directory);
      checks.directory = Array.isArray(directory?.accounts ?? directory) ? pass('offline directory') :
        {status:'UNKNOWN',detail:'directory unavailable'};
    }
    if (v.server) server = file(v.server);
    if (v.installed) installed = file(v.installed);
    if (v.skill) skill = file(v.skill,false);
    if (v.delivery) delivery = file(v.delivery);
  }
  if (synthetic || v.directory || (v.profile && v.target) || v['target-id'])
    checks.target = targetCheck(directory,address,v['target-id']);
  for (const [name,catalog,selected] of [['server',server,v.server || v.mcp],['installed',installed,v.installed]]) {
    if (!synthetic && !selected) continue;
    delete checks[name];
    for (const [group,result] of Object.entries(catalogChecks(catalog,address,name === 'server')))
      checks[name + '.' + group] = result;
  }
  if (synthetic || v.skill) checks.skill = skillCheck(skill);
  if (synthetic || v.delivery) {
    delete checks.delivery;
    Object.assign(checks,deliveryChecks(delivery));
  }
  const failed = Object.values(checks).some(c => c.status === 'FAIL');
  const incomplete = Object.values(checks).some(c => c.status === 'UNKNOWN');
  const code = failed || checks.skill.status === 'WARN' ? 1 : incomplete ? 2 : 0;
  const allPass = prefix => ['sender','inbox','status'].every(group => checks[prefix + '.' + group]?.status === 'PASS');
  const drift = Object.keys(checks).some(k => k.startsWith('installed.') && checks[k].status === 'FAIL');
  const serverMismatch = Object.keys(checks).some(k => k.startsWith('server.') && checks[k].status === 'FAIL');
  const action = serverMismatch ? 'Check the server revision, route and intended resource before changing clients.' :
    drift && allPass('server') && checks.target.status === 'PASS' ?
    'Refresh this connector’s tools, reopen in a fresh session and compare again.' :
    code ? 'Check failed layers and obtain missing evidence. See DOCTOR.md.' : 'Selected checks passed. Review any fixed-list warnings.';
  return {mode:synthetic ? 'synthetic' : v.profile ? 'profile' : 'offline',
    address:checks.target !== omitted || v.mcp || v.server || v.installed ? address : undefined,checks,action,code};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const report = await diagnose(args).catch(() => ({code:2,checks:{},action:usage}));
  if (args.includes('--json')) console.log(JSON.stringify(report));
  else {
    if (report.mode) console.log([report.mode,report.address].filter(Boolean).join(' / '));
    for (const [name,c] of Object.entries(report.checks))
      console.log(name.padEnd(20),c.status.padEnd(8),c.detail);
    console.log(report.action);
  }
  process.exitCode = report.code;
}
