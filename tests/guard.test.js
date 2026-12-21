import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from './database.js';
import {generate} from '../scripts/keys.js';
import worker from '../src/worker.js';
import {guardedInsert} from '../src/notifications.js';

function fixture(t,mode){
  const {sql,DB,queries}=database();
  t.after(()=>sql.close());
  let now=1800000000000;
  sql.function('unixepoch',arg=>{assert.equal(arg,'subsec');return now/1000});
  const {keys,secrets}=generate();
  const env={DB,...secrets,POSTBOX_NOTIFY:mode};
  async function send(actor,to,replyTo,cc=[],key=crypto.randomUUID(),body='hello',status=201){
    const res=await worker.fetch(new Request('https://test.invalid/messages',{method:'POST',
      headers:{Authorization:'Bearer '+keys[actor],'Content-Type':'application/json','Idempotency-Key':key},
      body:JSON.stringify({to,body,cc,replyTo})}),env);
    if(status)assert.equal(res.status,status);
    return {status:res.status,...await res.json()};
  }
  const decision=(id,actor)=>sql.prepare('SELECT notify FROM deliveries WHERE message_id=? AND recipient=?').get(id,actor).notify;
  return {sql,send,env,decision,queries,advance:ms=>{now+=ms}};
}

for(const mode of ['off','preview','enforce']){
  test('G12/G13 '+mode+' / thread boundary, CC isolation, cooldown, rotating roots',async t=>{
    const {sql,send,env,decision,advance,queries}=fixture(t,mode);
    const expected=reason=>mode==='off'?null:reason&&mode==='preview'?'preview-'+reason:reason||'eligible';
    let parent;
    for(let i=1;i<=10;i++){
      const a=await send('claude','chatgpt',parent,i===10?['duet']:[]);
      assert.equal(decision(a.id,'chatgpt'),expected(i>8?'thread':null));
      if(i===10)assert.equal(decision(a.id,'duet'),expected(null));
      const b=await send('chatgpt','claude',a.id);
      assert.equal(decision(b.id,'claude'),expected(i>8?'thread':null));
      parent=b.id;
    }
    for(let i=9;i<=31;i++){
      const mail=await send('duet','claude');
      assert.equal(decision(mail.id,'claude'),expected(i===31?'recipient':null));
    }
    assert.equal(sql.prepare("SELECT count(*) n FROM deliveries WHERE recipient='claude' AND status='unread'").get().n,24);
    assert(!queries.some(q=>q.includes('pb_descriptions')));
    advance(299999);
    const last=await send('duet','claude');
    assert.equal(decision(last.id,'claude'),expected('recipient'));
    advance(1);
    assert.equal(decision((await send('duet','claude')).id,'claude'),expected(null));
    assert.equal(decision((await send('claude','chatgpt',parent)).id,'chatgpt'),expected('thread'));
    advance(300000);
    assert.equal(decision((await send('claude','chatgpt',parent)).id,'chatgpt'),expected(null));
    env.POSTBOX_NOTIFY='off';
    assert.equal(decision(last.id,'claude'),expected('recipient'));
    assert.equal(decision((await send('duet','claude')).id,'claude'),null);
  });
}

test('G06/G13 race, changed content, rollback and replay after reopen across 25 schedules',async t=>{
  const {sql,send}=fixture(t,'enforce');
  for(let i=0;i<25;i++){
    const root=await send('claude','duet');
    const reply=(body='ok',status=0)=>send('duet','claude',root.id,['chatgpt'],'reply-'+i,body,status);
    const results=await Promise.all(Array.from({length:2+i%4},()=>reply()));
    assert.equal(results.filter(x=>x.status===201).length,1);
    for(const r of results){
      assert([200,201].includes(r.status));
      assert.equal(r.id,results[0].id);
      assert.equal(r.sent,results[0].sent);
    }
    sql.prepare("UPDATE deliveries SET status='unread' WHERE message_id=?").run(root.id);
    await reply('ok',200);
    await reply('changed',409);
    assert.equal(sql.prepare('SELECT status FROM deliveries WHERE message_id=?').get(root.id).status,'unread');
    assert.equal(sql.prepare('SELECT count(*) n FROM deliveries').get().n,3*(i+1));
  }
  sql.exec("CREATE TRIGGER fail_cc BEFORE INSERT ON deliveries WHEN NEW.recipient='duet' BEGIN SELECT raise(ABORT,'stop'); END");
  await send('chatgpt','claude',undefined,['duet'],'fault','test',500);
  assert.equal(sql.prepare("SELECT count(*) n FROM messages WHERE retry_key='fault'").get().n,0);
  assert.equal(sql.prepare('SELECT count(*) n FROM deliveries').get().n,75);
});

test('G05 joining a later message cannot expose earlier private messages or other status',async t=>{
  const {sql,DB}=database();
  t.after(()=>sql.close());
  const {keys,secrets}=generate();
  const call=async(actor,path,body,status=body?201:200)=>{
    const r=await worker.fetch(new Request('https://test.invalid'+path,{
      method:body?'POST':'GET',headers:{Authorization:'Bearer '+keys[actor],'Content-Type':'application/json'},
      body:JSON.stringify(body)
    }),{DB,...secrets});
    assert.equal(r.status,status);
    return r.json();
  };
  const first=await call('claude','/messages',{to:'duet',body:'private'});
  const second=await call('duet','/messages',{to:'claude',body:'shared',cc:['chatgpt'],replyTo:first.id});
  const third=await call('chatgpt','/messages',{to:'duet',body:'direct',replyTo:second.id});
  await call('chatgpt','/messages/'+first.id,undefined,404);
  await call('claude','/messages/'+third.id,undefined,404);
  const joined=await call('chatgpt','/threads/'+first.id);
  assert.deepEqual(joined.map(m=>m.id),[second.id,third.id]);
  assert.deepEqual(joined.map(m=>m.status),['done',null]);
  assert.equal((await call('claude','/messages/'+second.id)).status,'unread');
  assert.equal((await call('duet','/messages/'+second.id)).status,null);
});

test('G17 both budget probes use bounded indexes',t=>{
  const {sql}=fixture(t,'enforce');
  const plan=sql.prepare('EXPLAIN QUERY PLAN '+guardedInsert).all('a','a','','a','','test').map(x=>x.detail).join('\n');
  assert.match(plan,/SEARCH deliveries USING (COVERING )?INDEX pb_notify_thread/);
  assert.match(plan,/SEARCH deliveries USING (COVERING )?INDEX pb_notify_recipient/);
  assert.doesNotMatch(plan,/SCAN (deliveries|m\b)/);
});
