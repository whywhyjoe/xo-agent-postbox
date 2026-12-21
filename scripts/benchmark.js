// Local SQLite only. To compare a trusted baseline checkout use --base <path>.
import {database} from '../tests/database.js';
import {generate} from './keys.js';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomBytes,createHash} from 'node:crypto';
import {guardedInsert} from '../src/notifications.js';
import assert from 'node:assert/strict';

async function measure(root,mode){
  const load=file=>import(pathToFileURL(resolve(root,'src',file)));
  const {default:worker}=await load('worker.js');
  const {subscription,drain}=await load('events.js');
  const {keyId}=await load('auth.js');
  const {sql,DB,queries}=database(':memory:',join(root,'migrations'));
  const {keys,secrets}=generate(),metadata={},digests=JSON.parse(secrets.POSTBOX_KEYS);
  for(let i=0;i<20;i++){
    metadata['agent'+i]={name:'Agent '+i,type:'Assistant'};
    digests['agent'+i]=createHash('sha256').update('synthetic'+i).digest('hex');
  }
  const env={DB,POSTBOX_KEYS:JSON.stringify(digests),POSTBOX_ACCOUNTS:JSON.stringify(metadata),POSTBOX_NOTIFY:mode};
  const add=sql.prepare(`INSERT INTO messages(sender,recipient,cc,priority,body,data,attachments,sent,attempt,retry_key,root)
    VALUES ('claude',?,'[]','normal','history','{}','[]','2025-01-01T00:00:00.000Z',?,?,?)`);
  const deliver=sql.prepare('INSERT INTO deliveries(message_id,recipient) VALUES (?,?)');
  const seed=(i,to,root=null)=>{
    add.run(to,String(i),String(i),root);
    deliver.run(i,to);
  };
  sql.exec('BEGIN');
  for(let i=1;i<=10000;i++)seed(i,i%2?'chatgpt':'agent'+(i/2%20),i>1&&i<=2000?1:null);
  sql.exec('COMMIT');
  const original=globalThis.fetch;
  let callbacks=0;
  globalThis.fetch=async(_,init)=>{
    const {challenge}=JSON.parse(init.body);
    if(challenge)return Response.json({challenge});
    callbacks++;
    return new Response(null,{status:204});
  };
  try{
    for(let i=0;i<5;i++){
      const grant={id:'g'+i,expires:Date.now()+3600000};
      sql.prepare('INSERT INTO pb_grants VALUES (?,?,?,?,?,?,?,?)').run(grant.id,'chatgpt',await keyId(env,'chatgpt'),
        'https://test.invalid/mcp/chatgpt','a'+i,'r'+i,grant.expires,grant.expires);
      const sub=await subscription('events/subscribe',{name:'message.created',delivery:{mode:'webhook',
        url:'https://connectors.api.openai.com/bench/'+i,secret:'whsec_'+randomBytes(32).toString('base64')}},env,'chatgpt',grant);
      assert(sub.result);
    }
    for(let i=10001;i<=10200;i++)seed(i,'chatgpt');
    async function request(path,post=false){
      const response=await worker.fetch(new Request('https://test.invalid'+path,{
        method:post?'POST':'GET',headers:{Authorization:'Bearer '+keys[post?'claude':'chatgpt'],'Content-Type':'application/json'},
        body:post?JSON.stringify({to:'chatgpt',body:'benchmark'}):undefined}),env);
      assert.equal(response.status,post?201:200);
      await response.json();
    }
    const stats={},plans={};
    for(const [name,run] of Object.entries({send:()=>request('/messages',true),open:()=>request('/messages?status=open'),
      thread:()=>request('/threads/1'),directory:()=>request('/accounts'),drain:()=>drain(env)})){
      const times=[],counts=[];
      for(let n=-8;n<50;n++){
        queries.length=0;
        callbacks=0;
        const start=performance.now();
        await run();
        const elapsed=performance.now()-start;
        if(name==='drain')assert.equal(callbacks,8);
        if(name==='send')assert(!queries.some(q=>q.includes('pb_descriptions')));
        if(n>=0){times.push(elapsed);counts.push(queries.length)}
      }
      times.sort((a,b)=>a-b);
      stats[name]={n:times.length,median:times[24],p95:times[47],maxStatements:Math.max(...counts)};
      plans[name]=[...new Set(queries)].map(q=>sql.prepare('EXPLAIN QUERY PLAN '+q).all().map(x=>x.detail));
    }
    if(mode==='enforce'){
      const plan=sql.prepare('EXPLAIN QUERY PLAN '+guardedInsert).all().map(x=>x.detail);
      assert(plan.some(p=>p.includes('pb_notify_thread')));
      assert(plan.some(p=>p.includes('pb_notify_recipient')));
    }
    return {mode,stats,plans};
  }finally{globalThis.fetch=original;sql.close()}
}
const base=process.argv[2]==='--base'?process.argv[3]:null;
const modes=base?['baseline','off','enforce']:['off','enforce'];
const runs=[];
for(let i=0;i<3;i++){
  for(const mode of modes)runs.push(await measure(mode==='baseline'?base:'.',mode));
  modes.push(modes.shift());
}
if(process.argv.includes('--json')){
  console.log(JSON.stringify({history:10000,backlog:200,subscriptions:5,warmup:8,concurrency:1,unit:'ms',runs},null,2));
}else{
  console.log('G17 SQLite 10k messages + 200 queued / 5 subscriptions / 8 warmups / 50 samples / milliseconds');
  for(const {mode,stats} of runs)console.log(mode,JSON.stringify(stats));
}
