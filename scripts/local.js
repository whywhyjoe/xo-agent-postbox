import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {generate} from './keys.js';
import {probe} from './doctor.js';
import {catalogChecks} from './doctor-inspect.js';
import candidate from '../src/worker.js';
import {drain} from '../src/events.js';

export function localConfig(config){
  const [db]=config.d1_databases;
  if(config.d1_databases.length!==1||db.binding!=='DB'||db.remote||
     db.database_id!=='00000000-0000-0000-0000-000000000000'||db.migrations_dir!=='migrations'||
     config.main!=='src/worker.js'||Object.keys(config).some(k=>![
       'name','main','compatibility_date','compatibility_flags','triggers','preview_urls','workers_dev',
       'observability','d1_databases'].includes(k)))throw Error('Use the unmodified local example with one offline DB.');
  return {name:'postbox-rehearsal',main:config.main,compatibility_date:config.compatibility_date,
    compatibility_flags:config.compatibility_flags,d1_databases:[{binding:'DB',database_name:'rehearsal',
      database_id:db.database_id,migrations_dir:'migrations'}]};
}

export async function local(){
  const config=localConfig(JSON.parse(readFileSync('wrangler.example.json')));
  const dir=mkdtempSync(join(tmpdir(),'postbox-local-'));
  const configPath=join(dir,'wrangler.json');
  process.env.XDG_CONFIG_HOME=dir;
  process.env.WRANGLER_SEND_METRICS='false';
  process.env.CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV='false';
  let worker;
  try{
    const require=createRequire(import.meta.url);
    const {unstable_dev,getPlatformProxy}=require('wrangler');
    const wrangler=join(dirname(require.resolve('wrangler/package.json')),'bin','wrangler.js');
    writeFileSync(configPath,JSON.stringify(config),{flag:'wx'});
    for(const folder of ['src','migrations']){
      mkdirSync(join(dir,folder));
      for(const file of readdirSync(folder).filter(f=>folder==='src'?f.endsWith('.js'):f.endsWith('.sql')&&f<'0005'))
        copyFileSync(join(folder,file),join(dir,folder,file));
    }
    const migrate=()=>execFileSync(process.execPath,[wrangler,'d1','migrations','apply','DB','--local',
      '--config',configPath,'--persist-to',dir,'--force'],{cwd:dir,stdio:'inherit'});
    migrate();
    // Upgrade in place. No real callback secrets or tokens, even in the seed.
    const open=()=>getPlatformProxy({configPath,remoteBindings:false,persist:{path:join(dir,'v3')}});
    const old=await open();
    const history=[
      "SELECT id,body,retry_key FROM messages WHERE id=1",
      "SELECT seq,message_id,recipient,status FROM deliveries WHERE message_id=1",
      "SELECT id,actor,expires FROM pb_grants WHERE id='old'",
      "SELECT id,actor,cursor,tries,grant_id FROM pb_subscriptions WHERE id='old'",
      "SELECT id,sender,retry_key FROM pb_message_receipts WHERE id=1",
      "SELECT id,name,type FROM pb_accounts WHERE id='previous'"
    ];
    const snapshot=async db=>(await db.batch(history.map(q=>db.prepare(q)))).map(r=>r.results);
    let before;
    try{
      const db=old.env.DB;
      await db.batch([
        "INSERT INTO messages(sender,recipient,cc,priority,body,data,attachments,sent,attempt,retry_key) VALUES('duet','claude','[]','normal','history','{}','[]','2025-01-01T00:00:00Z','old','old')",
        "INSERT INTO deliveries(message_id,recipient,status) VALUES(1,'claude','read')",
        "INSERT INTO pb_grants VALUES('old','chatgpt','fixture','local','sim-a','sim-r',1,1)",
        "INSERT INTO pb_subscriptions(id,actor,grant_id,sealed,cursor,expires,due,tries) VALUES('old','chatgpt','old','fixture',1,1,1,2)",
        "INSERT INTO pb_message_receipts(sender,retry_key,id,thread,sent,expires) VALUES('claude','previous',1,1,'2025-01-01',1)",
        "INSERT INTO pb_accounts VALUES('previous','Previous','Assistant','fixture','claude')"
      ].map(q=>db.prepare(q)));
      before=await snapshot(db);
      assert(before.every(rows=>rows.length===1));
      // Verify the actual D1 missing-schema errors before applying the upgrade.
      const {keys,secrets}=generate(),env={DB:db,...secrets};
      const directory=await candidate.fetch(new Request('https://example.invalid/accounts',{
        headers:{Authorization:'Bearer '+keys.claude}
      }),env);
      assert.equal(directory.status,200);
      assert((await directory.json()).accounts.some(a=>a.id==='previous'&&!a.description));
      await drain(env);
      await drain(env,true);
      assert.deepEqual(await snapshot(db),before);
      console.log('PASS: legacy D1 directory and deferred dispatch before upgrade');
    }finally{await old.dispose()}
    for(const file of readdirSync('migrations').filter(f=>f.endsWith('.sql')&&f>='0005'))
      copyFileSync(join('migrations',file),join(dir,'migrations',file));
    migrate();
    migrate();
    const {keys,secrets}=generate();
    worker=await unstable_dev(resolve(dir,config.main),{config:configPath,ip:'127.0.0.1',port:0,inspectorPort:0,
      local:true,persistTo:dir,envFiles:[],logLevel:'error',
      vars:{...secrets,POSTBOX_NOTIFY:'enforce',POSTBOX_DISPATCH:'paused'},
      experimental:{disableExperimentalWarning:true,disableDevRegistry:true,forceLocal:true,watch:false,liveReload:false}});
    assert.equal(worker.address,'127.0.0.1');
    const origin='http://127.0.0.1:'+worker.port;
    for(const [id,key] of Object.entries(keys)){
      const bearer=['claude','duet'].includes(id);
      const {checks,server}=await probe({origin,id},key,{mcp:bearer});
      for(const [name,c] of Object.entries(checks))assert.equal(c.status,'PASS',id+' '+name+' '+c.detail);
      if(bearer)for(const c of Object.values(catalogChecks(server,'claude',true)))assert.equal(c.status,'PASS');
      console.log(id,'PASS local REST /',bearer?'PASS bearer discovery':'OAuth simulated in test:worker','/ installed and idle unverified');
    }
    const request=()=>fetch(origin+'/messages',{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
      headers:{Authorization:'Bearer '+keys.duet,'Content-Type':'application/json','Idempotency-Key':'local-contention'},
      body:JSON.stringify({to:'claude',cc:['chatgpt'],body:'One logical probe'})});
    const responses=await Promise.all(Array.from({length:6},request));
    assert.equal(responses.filter(r=>r.status===201).length,1);
    assert(responses.every(r=>r.ok));
    const receipts=await Promise.all(responses.map(r=>r.json()));
    assert(receipts.every(r=>r.id===receipts[0].id&&r.sent===receipts[0].sent));
    const {conversations}=await import('../tests/conversations.js');
    await conversations(origin,keys);
    await conversations(origin,keys);
    await worker.stop();
    worker=null;
    const proxy=await open();
    try{
      const db=proxy.env.DB;
      assert.deepEqual(await snapshot(db),before);
      assert.equal((await db.prepare('SELECT notify FROM deliveries WHERE seq=1').first()).notify,null);
      const names=(await db.prepare('SELECT name FROM d1_migrations ORDER BY name').all()).results.map(r=>r.name);
      assert.deepEqual(names,readdirSync('migrations').filter(f=>f.endsWith('.sql')).sort());
      const {n}=await db.prepare("SELECT count(*) n FROM deliveries WHERE message_id=? AND notify='eligible'").bind(receipts[0].id).first();
      assert.equal(n,2);
    }finally{await proxy.dispose()}
    console.log('PASS G02 G06 G13 G15 G16 local HTTP, migration replay, concurrent sends and repeat conversations');
  }finally{
    await worker?.stop();
    rmSync(dir,{recursive:true,force:true,maxRetries:5});
  }
}
