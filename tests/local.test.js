import assert from 'node:assert/strict';
import test from 'node:test';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {readPrivate} from '../skills/postbox/scripts/profile.mjs';
import {withProfileLock} from '../skills/postbox/scripts/profile.mjs';
import {verifyPair} from '../scripts/setup-plan.js';
import {localConfig} from '../scripts/local.js';

test('G15 real starter key staging is private and refuses replacement on resume',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'postbox-stage-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true,maxRetries:3}));
  const run=()=>spawnSync(process.execPath,[resolve('scripts/keys.js')],{cwd,encoding:'utf8'});
  const first=run();
  assert.equal(first.status,0,first.stderr);
  const client=join(cwd,'.local','clients.json');
  const original=readPrivate(client);
  verifyPair(JSON.parse(original),JSON.parse(readPrivate(join(cwd,'.local','worker-secrets.json'))));
  assert.doesNotMatch(first.stdout,/pb_|POSTBOX_KEYS/);
  assert.notEqual(run().status,0);
  assert.equal(readPrivate(client)===original,true);
});

test('G15 missing both files cannot erase evidence of earlier credentials',async t=>{
  const cwd=mkdtempSync(join(tmpdir(),'postbox-recover-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true,maxRetries:3}));
  const journal=join(cwd,'.local','setup-state.json');
  await withProfileLock(journal,()=>{});
  const run=()=>spawnSync(process.execPath,[resolve('scripts/keys.js')],{cwd,encoding:'utf8'});
  const selection='1'.repeat(64);
  for(const record of [null,{stage:'keys',selection,pair:'2'.repeat(64)},{stage:'configured',selection,pair:'2'.repeat(64)}]){
    writeFileSync(journal,JSON.stringify(record),{mode:0o600});
    assert.match(run().stderr,/Restore the original journal/);
    assert.equal(existsSync(join(cwd,'.local','clients.json')),false);
  }
  writeFileSync(journal,JSON.stringify({stage:'configured',selection}),{mode:0o600});
  assert.equal(run().status,0);
});

test('G15 local rehearsal rejects remote bindings, alternate scripts and providers',()=>{
  const example=JSON.parse(readFileSync('wrangler.example.json'));
  const db=example.d1_databases[0];
  assert.equal(localConfig(example).d1_databases[0].binding,'DB');
  for(const change of [
    {main:'other.js'}, {services:[{remote:true}]}, {vars:{}}, {d1_databases:[db,db]},
    {d1_databases:[{...db,remote:true}]},{d1_databases:[{...db,database_id:crypto.randomUUID()}]},
    {d1_databases:[{...db,migrations_dir:'../elsewhere'}]}
  ])assert.throws(()=>localConfig({...example,...change}));
});
