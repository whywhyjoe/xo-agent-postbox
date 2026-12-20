import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from './database.js';
import {pathToFileURL} from 'node:url';
import {createHmac,randomBytes} from 'node:crypto';
import {generate} from '../scripts/keys.js';
import {keyId} from '../src/auth.js';
import {subscription,drain} from '../src/events.js';
import {delivery} from '../src/notifications.js';
import {readFileSync,readdirSync} from 'node:fs';

const day=86400000;
const signingKey=()=>'whsec_'+randomBytes(32).toString('base64');
const barrier=()=>Promise.withResolvers();

async function fixture(t){
  const {sql,DB,queries}=database();
  const fetch=globalThis.fetch,clock=Date.now;
  t.after(()=>{globalThis.fetch=fetch;Date.now=clock;sql.close()});
  let tick=clock()+day;
  Date.now=()=>tick;
  const env={DB,...generate().secrets};
  const seen=[];
  const api={sql,env,seen,queries,advance:ms=>{tick+=ms},respond:()=>204};
  globalThis.fetch=async(url,options)=>{
    const event=JSON.parse(options.body);
    if(event.type==='verification')return Response.json({challenge:event.challenge});
    const entry={event,headers:options.headers,body:options.body,url};
    seen.push(entry);
    return new Response(null,{status:await api.respond(entry)});
  };
  api.enroll=async(n=0,actor='chatgpt')=>{
    const grant={id:'g'+n,expires:tick+day};
    sql.prepare('INSERT INTO pb_grants VALUES (?,?,?,?,?,?,?,?)')
      .run(grant.id,actor,await keyId(env,actor),'https://example.invalid/mcp/'+actor,'a'+n,'r'+n,tick+3600000,grant.expires);
    const delivery={mode:'webhook',secret:signingKey(),url:'https://connectors.api.openai.com/test/'+n};
    const change=(method='events/subscribe')=>subscription(method,{name:'message.created',delivery},env,actor,grant);
    const {id}=(await change()).result;
    const state=()=>sql.prepare('SELECT * FROM pb_subscriptions WHERE id=?').get(id);
    return {id,state,delivery,change,grant};
  };
  api.queue=(actor='chatgpt',decision=null)=>{
    const id=sql.prepare(`INSERT INTO messages(sender,recipient,cc,priority,body,data,attachments,sent,attempt,retry_key)
      VALUES ('claude',?,'[]','normal','synthetic','{}','[]',?,?,?)`)
      .run(actor,new Date(tick).toISOString(),crypto.randomUUID(),crypto.randomUUID()).lastInsertRowid;
    // Old writers omit decision columns.
    if(decision===null)sql.prepare('INSERT INTO deliveries(message_id,recipient) VALUES (?,?)').run(id,actor);
    else sql.prepare('INSERT INTO deliveries(message_id,recipient,notify) VALUES (?,?,?)').run(id,actor,decision);
    return id;
  };
  return api;
}

test('G15 0004 with notifications off keeps directory and mail available and defers dispatch',async t=>{
  const {default:worker}=await import('../src/worker.js');
  const {sql,DB}=database(':memory:',false);
  t.after(()=>sql.close());
  for(const file of readdirSync('migrations').filter(f=>f.endsWith('.sql')&&f<'0005').sort())
    sql.exec(readFileSync('migrations/'+file,'utf8'));
  const {keys,secrets}=generate(),env={DB,...secrets};
  const request=(path,body)=>worker.fetch(new Request('https://example.invalid/'+path,{
    headers:{Authorization:'Bearer '+keys.claude,'Content-Type':'application/json'},
    method:body?'POST':'GET',body:JSON.stringify(body)
  }),env);
  const directory=await request('accounts');
  assert.equal(directory.status,200);
  assert((await directory.json()).accounts.some(a=>a.id==='chatgpt'&&!a.description));
  assert.equal((await request('messages',{to:'chatgpt',body:'synthetic'})).status,201);
  await drain(env);
  await drain(env,true);
  assert.equal(sql.prepare('SELECT status FROM deliveries').get().status,'unread');
  sql.exec('DROP TABLE pb_subscriptions');
  await assert.rejects(drain(env),/no such table: pb_subscriptions/);
});

for(const mode of ['off','preview','enforce']){
  test('G12/G13 ninth and final delivery with no later traffic in '+mode,async t=>{
    const f=await fixture(t),s=await f.enroll();
    f.env.POSTBOX_NOTIFY=mode;
    for(let i=1;i<=9;i++){
      const attempt=crypto.randomUUID();
      f.sql.prepare(`INSERT INTO messages(sender,recipient,cc,priority,body,data,attachments,sent,attempt,retry_key,root)
        VALUES ('claude','chatgpt','[]','normal','synthetic','{}','[]',?,?,?,?)`)
        .run(new Date(Date.now()).toISOString(),attempt,attempt,i===1?null:1);
      await delivery(f.env.DB,'chatgpt',attempt,mode).run();
    }
    await drain(f.env);
    const expected=[1,2,3,4,5,6,7,8];
    if(mode!=='enforce')expected.push(9);
    assert.deepEqual(f.seen.map(x=>x.event.data.message_id),expected);
    assert.equal(s.state().cursor,9);
    f.advance(600001);
    await drain(f.env,true);
    assert.deepEqual(f.seen.map(x=>x.event.data.message_id),expected);
    assert.equal(f.sql.prepare("SELECT count(*) n FROM deliveries WHERE status='unread'").get().n,9);
  });
}

test('G11 fair turns with a constant backlog, simultaneous drains, stalled and failing peers',async t=>{
  const f=await fixture(t);
  const subs=[];
  for(let i=0;i<7;i++)subs.push(await f.enroll(i));
  for(let n=0;n<20;n++)f.queue();
  const entered=barrier(),resume=barrier();
  f.respond=async e=>{
    if(e.url.endsWith('/0')){entered.resolve();await resume.promise}
    return e.url.endsWith('/1')?503:204;
  };
  const first=drain(f.env);
  await entered.promise;
  f.queue();
  await drain(f.env);
  const peers=subs.slice(4).map(s=>s.state().cursor);
  resume.resolve();
  await first;
  assert(peers.every(c=>c>0));
  assert.equal(subs[1].state().cursor,0);
  assert.equal(subs[1].state().tries,1);
  const before=subs.map(s=>s.state().cursor);
  for(let n=7;n<11;n++){
    await f.enroll(n);
    f.queue();
    await drain(f.env);
  }
  for(const [i,s] of subs.entries()){
    if(i!==1)assert(s.state().cursor>before[i],'busy peers progress despite newcomers '+i);
    const seq=f.seen.filter(e=>e.url===s.delivery.url).map(e=>e.event.data.message_id);
    assert.deepEqual(seq,Array.from({length:seq.length},(_,k)=>k+1));
  }
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM deliveries').get().n,25);
});

test('G10 stale callbacks cannot advance, reschedule or delete after lease expiration',async t=>{
  const f=await fixture(t);
  const s=await f.enroll();
  f.queue();
  for(const code of [204,503,410]){
    f.respond=()=>{f.advance(30001);return code};
    await drain(f.env);
    assert.equal(s.state()?.cursor,0);
    assert.equal(s.state()?.tries,0);
  }
  f.respond=()=>204;
  await drain(f.env);
  assert.equal(s.state().cursor,1);
  assert.equal(new Set(f.seen.map(e=>e.event.eventId)).size,1);
});

test('G17 dispatch uses indexed delivery seeks and bounded statements at saturation',async t=>{
  const f=await fixture(t);
  for(let i=0;i<5;i++)await f.enroll(i);
  for(let i=0;i<20;i++)f.queue();
  f.queries.length=0;
  await drain(f.env,true);
  assert.equal(f.seen.length,8);
  assert(f.queries.length<=33);
  const selects=f.queries.filter(q=>q.includes('FROM deliveries')||q.includes('JOIN deliveries'));
  assert.equal(selects.length,9);
  for(const q of selects){
    const plan=f.sql.prepare('EXPLAIN QUERY PLAN '+q).all().map(r=>r.detail).join('\n');
    // Newer SQLite prints EXISTS between the table name and USING.
    assert.match(plan,/SEARCH (deliveries|d)( EXISTS)? USING (COVERING )?INDEX pb_delivery \(recipient=\? AND seq>\?\)/);
    assert.doesNotMatch(plan,/TEMP B-TREE|SCAN (deliveries|d|m)\b/);
  }
});

test('G10/G11 delayed response and lost lease do not overwrite a newer checkpoint, 25 schedules',async t=>{
  const f=await fixture(t),s=await f.enroll();
  for(let n=0;n<25;n++){
    const entered=barrier(),resume=barrier();
    f.queue();
    f.respond=async()=>{
      f.respond=()=>204;
      entered.resolve();
      await resume.promise;
      return [410,503,413,204][n%4];
    };
    const old=drain(f.env);
    await entered.promise;
    f.queue();
    await drain(f.env);
    assert.equal(s.state().cursor,n*2);
    f.advance(30001);
    await Promise.all([drain(f.env),drain(f.env)]);
    resume.resolve();
    await old;
    assert.equal(s.state().cursor,(n+1)*2);
    assert.equal(s.state().tries,0);
    assert.equal(s.state().lease,null);
    assert.equal(f.seen.at(-3).event.eventId,f.seen.at(-2).event.eventId);
    assert.notEqual(f.seen.at(-1).event.eventId,f.seen.at(-2).event.eventId);
  }
});

test('G10 grant expiry, revocation and subscription replacement during callbacks',async t=>{
  const f=await fixture(t);
  let s=await f.enroll();
  f.queue();
  f.queue();
  f.respond=()=>{
    f.sql.prepare('UPDATE pb_grants SET expires=? WHERE id=?').run(Date.now()-1,s.grant.id);
    return 204;
  };
  await drain(f.env);
  assert.equal(f.seen.length,1);
  assert.equal(s.state()?.cursor??0,0);
  await drain(f.env,true);
  assert.equal(s.state(),undefined);
  s=await f.enroll(1);
  f.queue();
  f.respond=()=>{
    f.sql.prepare('DELETE FROM pb_grants WHERE id=?').run(s.grant.id);
    return 204;
  };
  await drain(f.env);
  assert.equal(s.state(),undefined);
  s=await f.enroll(2);
  f.queue();
  f.respond=async()=>{
    await s.change('events/unsubscribe');
    f.queue();
    await s.change();
    return 410;
  };
  await drain(f.env);
  assert.equal(s.state().cursor,5);
  assert.equal(s.state().tries,0);
  assert.equal(f.seen.length,3);
});

test('G10 lost HTTP response, signing rotation and exponential retry stop at six',async t=>{
  const f=await fixture(t),s=await f.enroll();
  const signature=(entry,secret)=>{
    const {headers,body}=entry;
    const input=headers['webhook-id']+'.'+headers['webhook-timestamp']+'.'+body;
    return 'v1,'+createHmac('sha256',Buffer.from(secret.slice(6),'base64')).update(input).digest('base64');
  };
  const old=s.delivery.secret;
  f.queue();
  f.queue();
  f.respond=()=>{throw Error('simulated lost response')};
  for(const [i,delay] of [30,60,120,240,480].entries()){
    await drain(f.env);
    assert.equal(s.state().outcome,'retry');
    assert.equal(s.state().cursor,0);
    assert.equal(s.state().tries,i+1);
    assert.equal(s.state().due-Date.now(),delay*1000);
    if(i===0){
      s.delivery.secret=signingKey();
      assert.equal((await s.change()).result.id,s.id);
    }
    f.advance(delay*1000-1);
    await drain(f.env);
    assert.equal(f.seen.length,i+1);
    f.advance(1);
  }
  f.respond=()=>f.seen.length===6?503:204;
  await drain(f.env);
  const attempts=f.seen.slice(0,6);
  assert.equal(f.seen.length,7);
  assert.deepEqual(attempts.map(e=>e.event.data),Array(6).fill({message_id:1,recipient:'chatgpt'}));
  assert.equal(new Set(attempts.map(e=>e.event.eventId)).size,1);
  for(const [i,e] of attempts.entries()){
    const expected=i?[signature(e,s.delivery.secret)]:[];
    if(i<4)expected.push(signature(e,old));
    assert.equal(e.headers['webhook-signature'],expected.join(' '));
  }
  assert.equal(s.state().terminal_at,Date.now());
  assert.equal(s.state().accepted_at,Date.now());
  assert.equal(s.state().outcome,'accepted');
  assert.equal(s.state().cursor,2);
  assert.equal(s.state().tries,0);
  assert.equal(f.seen.at(-1).event.data.message_id,2);
  assert.equal(f.sql.prepare("SELECT count(*) AS n FROM deliveries WHERE status='unread'").get().n,2);
});

test('G10 terminal 413, 410, subsequent expiration and cleanup while paused',async t=>{
  const f=await fixture(t),s=await f.enroll();
  f.queue();
  f.respond=()=>413;
  await drain(f.env);
  assert.equal(s.state().outcome,'oversize');
  assert.equal(s.state().cursor,1);
  assert.equal(s.state().terminal_at,Date.now());
  assert.equal(s.state().accepted_at,null);
  f.queue();
  f.respond=()=>410;
  await drain(f.env);
  assert.equal(s.state(),undefined);
  const gone=()=>f.sql.prepare('SELECT observed_at FROM pb_dispatch_gone WHERE actor=?').get('chatgpt');
  assert.equal(gone().observed_at,Date.now());
  assert.equal(f.sql.prepare("SELECT count(*) AS n FROM deliveries WHERE status='unread'").get().n,2);
  const next=await f.enroll(1);
  f.queue();
  f.env.POSTBOX_DISPATCH='paused';
  f.advance(day+120000);
  await drain(f.env,true);
  assert.equal(gone(),undefined);
  assert.equal(next.state(),undefined);
  assert.equal(f.seen.length,2);
});

for(const [name,value] of [['POSTBOX_DISPATCH','pause'],['POSTBOX_NOTIFY','enforced']]){
  test('G10 invalid '+name+' prevents callbacks and keeps the cursor until corrected',async t=>{
    const f=await fixture(t),s=await f.enroll();
    f.queue();
    f.env[name]=value;
    await assert.rejects(drain(f.env,true),new RegExp(name));
    assert.equal(f.seen.length,0);
    assert.equal(s.state().cursor,0);
    delete f.env[name];
    await drain(f.env);
    assert.equal(s.state().cursor,1);
  });
}

test('G07/G11/G18 unreadable callback settings preserve progress elsewhere and do not stall pruning',async t=>{
  const f=await fixture(t),s=await f.enroll(),peer=await f.enroll(1);
  const rollback=process.env.POSTBOX_ROLLBACK_MODULE;
  const {default:worker}=await import(rollback?pathToFileURL(rollback):'../src/worker.js');
  f.env.POSTBOX_RETENTION_MODE='purge';
  f.sql.prepare("UPDATE pb_subscriptions SET sealed='broken' WHERE id=?").run(s.id);
  f.queue();
  f.queue('duet');
  f.sql.exec("UPDATE messages SET sent='2020-01-01T00:00:00.000Z'");
  await assert.rejects(worker.scheduled({},f.env),AggregateError);
  assert.equal(s.state().cursor,0);
  assert.equal(peer.state().cursor,1);
  assert.deepEqual(f.sql.prepare('SELECT id FROM messages').all().map(x=>x.id),[1]);
  f.advance(30001);
  await worker.scheduled({},f.env);
  f.advance(300000);
  await worker.scheduled({},f.env);
  assert.equal(s.state().outcome,'configuration');
  assert.equal(s.state().cursor,0);
  assert.equal(f.seen.length,1);
});

test('G18 pause, compatibility rollback, suppressed backlog, retry and old-writer inserts',async t=>{
  const f=await fixture(t),s=await f.enroll();
  const rollback=process.env.POSTBOX_ROLLBACK_MODULE;
  const worker=rollback?(await import(pathToFileURL(rollback))).default:(await import('../src/worker.js')).default;
  const scheduled=()=>worker.scheduled({},f.env);
  f.queue();
  f.queue();
  f.queue('chatgpt','thread');
  f.queue('chatgpt','recipient');
  f.queue('chatgpt','preview-recipient');
  f.queue('chatgpt','eligible');
  f.respond=e=>e.event.data.message_id===2?502:204;
  await drain(f.env);
  assert.equal(s.state().cursor,1);
  assert.equal(s.state().tries,1);
  f.env.POSTBOX_DISPATCH='paused';
  f.advance(30001);
  await scheduled();
  assert.equal(s.state().cursor,1);
  assert.equal(f.seen.length,2);
  f.respond=()=>204;
  f.queue();
  delete f.env.POSTBOX_DISPATCH;
  await scheduled();
  assert.equal(s.state().cursor,7);
  assert.equal(s.state().accepted_at,Date.now());
  assert.equal(f.seen[1].event.eventId,f.seen[2].event.eventId);
  assert.deepEqual(f.seen.map(e=>e.event.data.message_id),[1,2,2,5,6,7]);
  for(let i=0;i<12;i++)f.queue('chatgpt','thread');
  f.queue();
  await scheduled();
  assert.equal(s.state().outcome,'suppressed');
  assert(s.state().cursor>7&&s.state().cursor<19);
  await scheduled();
  assert.equal(s.state().cursor,20);
  assert.equal(f.seen.at(-1).event.data.message_id,20);
  assert.equal(f.seen.length,7);
  assert.equal(f.sql.prepare("SELECT count(*) AS n FROM deliveries WHERE status='unread'").get().n,20);
});
