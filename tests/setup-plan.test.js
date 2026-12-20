import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {advance, plan, routes, verifyPair} from '../scripts/setup-plan.js';
import {generate, stageChange} from '../scripts/keys.js';

test('G15 every interrupted checkpoint resumes twice without a changed key, new target or skipped stage', () => {
  let journal;
  for (const stage of ['configured','keys','migrated','deployed','verified']) {
    const step = () => advance(journal,stage,'selection','pair',[],true);
    journal = step();
    assert.deepEqual(step(),journal);
    assert.deepEqual(step(),journal);
    assert.throws(() => advance(journal,stage,'other','pair',[],true),/differs/);
    assert.throws(() => advance(journal,stage,'selection','changed',[],true),/differs/);
  }
  assert.throws(() => advance(undefined,'keys','target','pair',[],true),/out-of-order/);
  assert.throws(() => advance(undefined,'configured','target',null,[],true),/Recover/);
  assert.throws(() => advance({stage:'keys',selection:'a',pair:'p'},'migrated','a','p',['pending'],true),/pending/);
  assert.throws(() => advance({stage:'migrated',selection:'a',pair:'p'},'deployed','a','p',[],false),/exists/);
});

test('G15 guide derives routes from the verified key pair without printing keys, names or metadata', () => {
  const original = generate();
  const {keys,secrets} = stageChange(original,'add','gemini',{name:'sensitive-label',type:'Gemini'});
  const installed = verifyPair(keys,secrets);
  const guide = routes(installed,[{id:'reviewer',address:'reviewer',enabled:true,description:'sensitive-description'}]).join('\n');
  for (const {id,address} of installed.values()) assert.ok(guide.includes(address + ' /mcp/' + id));
  assert.match(guide,/Google OAuth.*Gemini Chat and Spark/);
  assert.match(guide,/OpenAI OAuth/);
  assert.match(guide,/reviewer \/mcp\/reviewer/);
  assert.doesNotMatch(guide,/sensitive|pb_|[a-f0-9]{64}/);
  assert.throws(() => routes(installed,[{id:keys.duet,address:keys.duet,enabled:true}]),/validated/);
  assert.throws(() => routes(installed,[{id:'claude',address:'other',enabled:true}]),/disagree/);
  assert.throws(() => verifyPair(generate().keys,original.secrets),/Conflicting/);
  const alias = new Map(installed);
  alias.set('duet',{...installed.get('duet'),address:'preferred'});
  const row = {id:'preferred',address:'preferred',enabled:true};
  assert.throws(()=>routes(alias,[row]),/directory/);
  assert.throws(()=>routes(installed,[row,row]),/Duplicate/);
});

test('G15 plan does no network or writes, validates snapshots and privately resumes a configured installation', async t => {
  const root = mkdtempSync(join(tmpdir(),'postbox-plan-'));
  const previous = process.env.CLOUDFLARE_ACCOUNT_ID;
  t.after(() => {
    if (previous === undefined) delete process.env.CLOUDFLARE_ACCOUNT_ID;
    else process.env.CLOUDFLARE_ACCOUNT_ID = previous;
    rmSync(root,{recursive:true,force:true});
  });
  t.mock.method(globalThis,'fetch',assert.fail);
  const log = [];
  t.mock.method(console,'log',line => log.push(line));
  const write = (path,data) => writeFileSync(join(root,path),JSON.stringify(data),{mode:0o600});
  const run = (...args) => plan(args,root);
  mkdirSync(join(root,'node_modules/wrangler'),{recursive:true});
  mkdirSync(join(root,'migrations'));
  write('node_modules/wrangler/package.json',{version:'1'});
  write('package-lock.json',{packages:{'node_modules/wrangler':{version:'1'}}});
  write('migrations/0001_test.sql',{});
  await run('--plan');
  assert.match(log.join(' '),/fresh checkout only/);
  await assert.rejects(run('--plan','--plan'),/Invalid setup/);
  await assert.rejects(run('--plan','--target','a','--target','b'),/Invalid setup/);
  const account = process.env.CLOUDFLARE_ACCOUNT_ID = 'a'.repeat(32);
  const databaseId = '11111111-2222-3333-4444-555555555555';
  const target = {account,worker:'mail',origin:'https://mail.example.workers.dev',workerExists:false,
    database:'mail',databaseId,databaseExists:true,applied:[]};
  const config = {name:'mail',main:'src/worker.js',d1_databases:[{binding:'DB',database_name:'mail',database_id:databaseId}]};
  write('wrangler.json',config);
  const path = join(root,'operator.json');
  const record = stage => run('--apply','--target',path,'--record',stage);
  const predeploy = () => run('--predeploy','--target',path,'--config','wrangler.json');
  await assert.rejects(run('--predeploy'),/Use --plan/);
  await assert.rejects(run('--predeploy','--plan','--target',path),/Use --plan/);
  for (const changes of [{origin:'https://other.example.workers.dev'},{account:'x'},{databaseId:'x'},
    {applied:null},{applied:[null]},{applied:['unknown.sql']},{applied:['0001_test.sql','0001_test.sql']}]) {
    write('operator.json',{...target,...changes});
    await assert.rejects(record('configured'),/inconsistent|migration/);
    await assert.rejects(predeploy(),/inconsistent|migration/);
  }
  write('operator.json',target);
  await run('--plan','--target',path);
  await assert.rejects(predeploy(),/pending/);
  write('operator.json',{...target,applied:['0001_test.sql']});
  await assert.rejects(predeploy(),/migrated/);
  write('operator.json',target);
  const modes = [{POSTBOX_NOTIFY:'sensitive-typo'},{POSTBOX_DISPATCH:'sensitive-typo'},{POSTBOX_NOTIFY:'enforce'}];
  for (const vars of modes) {
    write('wrangler.json',{...config,vars});
    await assert.rejects(predeploy(),new RegExp(Object.keys(vars)[0]));
    await assert.rejects(record('deployed'),new RegExp(Object.keys(vars)[0]));
  }
  config.vars = {POSTBOX_NOTIFY:'preview',POSTBOX_DISPATCH:'paused'};
  write('wrangler.json',config);
  assert.equal(existsSync(join(root,'.local')),false);
  await record('configured');
  const journal = join(root,'.local/setup-state.json');
  const read = () => readFileSync(journal,'utf8');
  const configured = read();
  await record('configured');
  assert.equal(read(),configured);
  const {keys,secrets} = generate();
  write('.local/clients.json',keys);
  await assert.rejects(record('keys'),/Incomplete credential pair/);
  await assert.rejects(predeploy(),/Incomplete credential pair/);
  for (const vars of modes) {
    write('.local/worker-secrets.json',{...secrets,...vars});
    await assert.rejects(predeploy(),new RegExp(Object.keys(vars)[0]));
    await assert.rejects(record('deployed'),new RegExp(Object.keys(vars)[0]));
  }
  assert.doesNotMatch(log.join(' '),/sensitive-typo/);
  write('.local/worker-secrets.json',secrets);
  await record('keys');
  const saved = read();
  assert.equal(JSON.parse(saved).stage,'keys');
  assert.equal(readFileSync(join(root,'.local/clients.json'),'utf8'),JSON.stringify(keys));
  assert.doesNotMatch(log.join(' ') + saved,/pb_|POSTBOX_KEYS/);
  write('wrangler.json',{...config,compatibility_date:'2026-01-01'});
  await assert.rejects(record('keys'),/differs/);
  assert.equal(read(),saved);
  // Re-open the disk journal after losing the caller's response at each
  // remaining boundary. Provider observations here are synthetic.
  write('wrangler.json',config);
  target.applied=['0001_test.sql'];
  write('operator.json',target);
  await assert.rejects(predeploy(),/migrated/);
  for(const stage of ['migrated','deployed','verified']){
    if(stage==='deployed')target.workerExists=true;
    write('operator.json',target);
    await assert.rejects(async()=>{
      await record(stage);
      throw Error('interrupted after '+stage);
    },/interrupted after/);
    const committed=read();
    assert.equal(JSON.parse(committed).stage,stage);
    await predeploy();
    assert.equal(read(),committed);
    await record(stage);
    assert.equal(read(),committed);
    assert.equal(readFileSync(join(root,'.local/clients.json'),'utf8')===JSON.stringify(keys),true);
  }
  write('operator.json',{...target,applied:[]});
  await assert.rejects(predeploy(),/pending/);
  write('operator.json',target);
  write('.local/worker-secrets.json',{...secrets,POSTBOX_NOTIFY:'off'});
  await assert.rejects(predeploy(),/Conflicting POSTBOX_NOTIFY/);
  write('.local/worker-secrets.json',{...secrets,POSTBOX_DISPATCH:'paused'});
  await assert.rejects(predeploy(),/differs/);
  write('.local/worker-secrets.json',secrets);
  write('.local/setup-state.json',{...JSON.parse(read()),pair:''});
  await assert.rejects(predeploy(),/differs|Invalid setup checkpoint/);
  write('wrangler.connectors.json',config);
  await assert.rejects(run('--plan'),/Choose one/);
});
