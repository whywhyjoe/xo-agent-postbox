import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {diagnose, probe} from '../scripts/doctor.js';
import {catalogChecks, deliveryChecks, fixture, skillCheck, targetCheck} from '../scripts/doctor-inspect.js';
import worker from '../src/worker.js';
import {generate} from '../scripts/keys.js';

const actor = 'duet', origin = 'https://postbox.invalid', profile = {id:actor,origin};
const inspect = (tools, server = false) => catalogChecks(tools,'gemini',server);
const send = c => c.tools.find(t => t.name === 'send').inputSchema;

test('G08 CC array restrictions cannot hide behind permissive item schemas',()=>{
  const catalog=fixture(false);
  const cc=send(catalog).properties.cc;
  cc.enum=[['duet']];
  assert.equal(inspect(catalog).sender.status,'FAIL');
  delete cc.enum;
  cc.contains={const:'duet'};
  assert.equal(inspect(catalog).sender.status,'UNKNOWN');
});

test('G03/G08 CLI separates four-ID client from a dynamic server, repaired and missing exports', () => {
  function run(...args) {
    const p = spawnSync(process.execPath,['scripts/doctor.js','--json',...args],
      {encoding:'utf8',env:{...process.env,POSTBOX_PROFILE:'must-never-default-to-this'}});
    const body = JSON.parse(p.stdout);
    assert.equal(p.status,body.code);
    return body;
  }
  const stale = run('--fixture','stale');
  assert.equal(stale.code,1);
  assert.equal(stale.checks['server.sender'].status,'PASS');
  assert.match(stale.checks['installed.sender'].detail,/send.to.*send.cc/);
  assert.match(stale.checks['installed.inbox'].detail,/inbox.from.*inbox.to.*accounts missing/);
  assert.equal(stale.checks.skill.status,'WARN');
  assert.equal(stale.checks.execution.status,'UNKNOWN');
  assert.match(stale.action,/Refresh this connector/);
  assert.equal(run('--fixture','repaired').code,0);
  assert.equal(run('--fixture','stale','--fixture','repaired').code,2);
  assert.equal(run('--profile','one','--profile','two').code,2);
  const unavailable = run('--installed','missing-catalog.json');
  assert.equal(unavailable.code,2);
  assert.equal(unavailable.checks['installed.sender'].status,'UNKNOWN');
  assert.equal(unavailable.checks.service.status,'OMITTED');
  assert.equal(run('--fixture','stale','--profile','ignored').code,2);
  assert.equal(run().code,2);
});

test('G08 profile selects only its pinned origin, listing the actual bearer Worker catalog without mail access', async () => {
  const {keys,secrets} = generate();
  const calls = [], statements = [];
  const DB = {prepare(sql) {
    statements.push(sql);
    return {bind(){return this},all(){return {results:[]}}};
  }};
  const result = await probe(profile,keys.duet,{actor,mcp:true},async (url,init) => {
    const path = new URL(url).pathname;
    calls.push([url,init.redirect,init.body ? JSON.parse(init.body).method : init.method,!!init.headers.Authorization]);
    return worker.fetch(new Request(url,init),{...secrets,DB});
  });
  assert.deepEqual(calls,[
    [origin + '/health','error','GET',false],
    [origin + '/me','error','GET',true],
    [origin + '/accounts','error','GET',true],
    ...['initialize','notifications/initialized','tools/list'].map(method => [origin + '/mcp/duet','error',method,true])
  ]);
  assert.ok(statements.every(sql => /^\s*SELECT\b/i.test(sql) && !/messages|deliveries/.test(sql)));
  assert.equal(result.checks.discovery.status,'PASS');
  assert.ok(Object.values(inspect(result.server,true)).every(x => x.status === 'PASS'));
  assert.ok(!JSON.stringify(result).includes(keys.duet));
});

test('G08 older server, fixed allowlist, CC-only mismatch, replyTo, required arguments and unsupported constraints', () => {
  assert.equal(inspect(fixture(true),true).inbox.status,'FAIL');
  assert.equal(inspect('a text description').sender.status,'UNKNOWN');
  assert.equal(inspect(['send','inbox']).sender.status,'UNKNOWN');
  assert.equal(inspect({...fixture(false),nextCursor:'more'}).sender.status,'UNKNOWN');
  const current = fixture(false), schema = send(current);
  schema.properties.priority = {enum:['high','low']};
  assert.equal(inspect(current).sender.status,'PASS');
  schema.properties.cc.items = {type:'string',enum:['duet']};
  assert.equal(inspect(current).sender.detail,'send.cc excludes target');
  schema.properties.cc.items.enum.push('gemini');
  assert.equal(inspect(current).sender.status,'WARN');
  assert.equal(inspect(current,true).sender.status,'FAIL');
  schema.properties.cc.items = {type:'string',pattern:'(a+)+$'};
  assert.equal(inspect(current).sender.status,'UNKNOWN');
  delete schema.properties.replyTo;
  schema.required = ['to','body'];
  assert.match(inspect(current).sender.detail,/required arguments.*replyTo/);
});

test('G08 distinguish missing provisioning, disabled, alias, wrong profile and independent skill drift', async t => {
  const a = [{id:'gemini',address:'fifth',enabled:true}];
  assert.equal(targetCheck(a,'fifth','gemini').status,'PASS');
  assert.match(targetCheck(a,'other','gemini').detail,/alias mismatch/);
  assert.match(targetCheck(a,'other').detail,/not provisioned/);
  a[0].enabled = false;
  assert.match(targetCheck(a,'fifth').detail,/disabled/);
  const mismatch = await probe(profile,'synthetic',{actor:'different'},assert.fail);
  assert.match(mismatch.checks.identity.detail,/wrong profile/);
  const root = mkdtempSync(join(tmpdir(),'doctor-test-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const path = join(root,'skill.txt');
  writeFileSync(path,'Recipients are limited to four peers.');
  assert.equal((await diagnose(['--skill',path])).code,1);
  assert.equal(skillCheck('Use the directory with your assigned account and replyTo').status,'PASS');
  const catalog = join(root,'catalog.json');
  writeFileSync(catalog,JSON.stringify(fixture(false)));
  assert.equal((await diagnose(['--installed',catalog])).code,0);
  const missing = await diagnose(['--profile',join(root,'missing.json'),'--installed',catalog]);
  assert.equal(missing.code,2);
  assert.equal(missing.checks['installed.sender'].status,'PASS');
  assert.equal((await diagnose(['--installed',catalog,'--skill',path])).code,1);
  assert.equal((await diagnose(['--installed',catalog,'--server','missing.json'])).code,2);
});

test('G08 authentication, storage, unreachable and mismatched identity halt discovery without printing sensitive errors', async () => {
  const withMe = (me,accounts) => probe(profile,'synthetic',{mcp:true},async url => {
    if (url.endsWith('/health')) return Response.json({ok:true});
    if (url.endsWith('/me')) return me;
    return accounts;
  });
  const unavailable = await probe(profile,'synthetic',{},async () => {throw Error('sensitive');});
  assert.match(unavailable.checks.service.detail,/unreachable/);
  assert.doesNotMatch(JSON.stringify(unavailable),/sensitive/);
  assert.match((await withMe(new Response('',{status:401}))).checks.identity.detail,/authentication/);
  assert.match((await withMe(Response.json({actor:'other'}))).checks.identity.detail,/wrong authenticated/);
  assert.match((await withMe(Response.json({actor}),new Response('',{status:503}))).checks.directory.detail,/storage/);
});

test('G08 discovery follows opaque cursors, refuses cycles and never invokes a mail tool', async () => {
  async function paginated(cycle) {
    const calls = [];
    const report = await probe(profile,'synthetic',{mcp:true},async (url,init) => {
      if (!init.body) return Response.json({ok:true,actor,accounts:[]});
      const {id,method,params} = JSON.parse(init.body);
      calls.push(method);
      if (method === 'initialize') return Response.json({id,result:{serverInfo:{name:'postbox-duet'}}});
      if (method === 'notifications/initialized') return new Response(null,{status:202});
      const tools = fixture(false).tools;
      return Response.json({id,result:{tools:params.cursor ? tools.slice(1) : tools.slice(0,1),
        nextCursor:!params.cursor || cycle ? 'page-2' : undefined}});
    });
    assert.deepEqual(calls,['initialize','notifications/initialized','tools/list','tools/list']);
    return report;
  }
  assert.equal((await paginated(false)).server.tools.length,4);
  assert.equal((await paginated(true)).checks.discovery.status,'FAIL');
});

test('G08/G10 operator evidence never infers execution or grants from callback acceptance', () => {
  const accepted = deliveryChecks({callback:'accepted'});
  assert.match(accepted.callback.detail,/transport only/);
  assert.equal(accepted.execution.status,'UNKNOWN');
  assert.equal(accepted.grant.status,'UNKNOWN');
  assert.equal(deliveryChecks({execution:'unsupported'}).execution.status,'N/A');
  assert.equal(deliveryChecks({grant:'expired'}).grant.status,'FAIL');
  assert.equal(deliveryChecks({callback:'suppressed'}).callback.detail,'suppressed');
});
