import assert from 'node:assert/strict';
import {generate} from '../scripts/keys.js';
import {runRetention} from '../src/retention.js';
import worker from '../src/worker.js';

export async function verifyRetention(DB){
  const {keys,secrets}=generate();
  const env={DB,...secrets,POSTBOX_RETENTION_DONE_DAYS:'1',POSTBOX_RETENTION_READ_DAYS:'2',
    POSTBOX_RETENTION_UNREAD_DAYS:'3'};
  const now=Date.now();
  const age=days=>new Date(now-days*86400000).toISOString();
  const run=(mode,settings={})=>runRetention({...env,POSTBOX_RETENTION_MODE:mode,...settings},now);
  const q=(sql,...args)=>DB.prepare(sql).bind(...args);
  const count=async(table)=>Number((await q('SELECT count(*) AS n FROM '+table).first()).n);
  const dbNow=(await q("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS now").first()).now;
  const state=(id,recipient)=>q('SELECT seq,status,done_at FROM deliveries WHERE message_id=? AND recipient=?',id,recipient).first();
  async function call(status,actor,path,method='GET',body,key,db=DB){
    const headers={Authorization:'Bearer '+keys[actor],'Content-Type':'application/json'};
    if(key)headers['Idempotency-Key']=key;
    const res=await worker.fetch(new Request('https://postbox.invalid'+path,{
      method,headers,body:JSON.stringify(body)
    }),{...env,DB:db});
    const value=await res.json();
    assert.equal(res.status,status,actor+' '+path+' '+JSON.stringify(value));
    return value;
  }
  const send=(status,actor,body,key,db)=>call(status,actor,'/messages','POST',body,key,db);
  const set=(id,actor,status)=>call(200,actor,'/messages/'+id,'PATCH',{status});
  const sent=(id,days)=>q('UPDATE messages SET sent=? WHERE id=?',age(days),id).run();
  const closed=(id,actor,days)=>q('UPDATE deliveries SET done_at=? WHERE message_id=? AND recipient=?',age(days),id,actor).run();
  const empty={threads:0,messages:0,oldestAgeDays:null};

  const rootInput={to:'claude',cc:['duet'],subject:'Inherited',body:'Retention root'};
  const root=await send(201,'chatgpt',rootInput,'retain-root');
  await sent(root.id,2.5);
  await set(root.id,'claude','done');
  assert((await state(root.id,'claude')).done_at>=dbNow);
  await closed(root.id,'claude',2);
  await set(root.id,'claude','done');
  assert.equal((await state(root.id,'claude')).done_at,age(2));
  await set(root.id,'claude','unread');
  assert.equal((await state(root.id,'claude')).done_at,null);
  const replyInput={to:'chatgpt',body:'Retention reply',replyTo:root.id};
  const reply=await send(201,'claude',replyInput,'retain-reply');
  assert((await state(root.id,'claude')).done_at>=dbNow);
  await closed(root.id,'claude',2);
  await sent(reply.id,4);
  assert.deepEqual(await run('preview'),empty,'An unread CC delivery keeps the whole thread');
  await set(root.id,'duet','read');
  assert.deepEqual(await run('preview',{POSTBOX_RETENTION_READ_DAYS:'0'}),empty,'Read retention can be disabled');
  assert.deepEqual(await run('preview',{POSTBOX_RETENTION_DONE_DAYS:'0'}),empty,'Done retention can be disabled');
  assert.deepEqual(await run('preview',{POSTBOX_RETENTION_UNREAD_DAYS:'0'}),empty,'Unread retention can be disabled');
  await sent(reply.id,1);
  assert.deepEqual(await run('preview'),empty,'A newer reply protects older thread members');
  await sent(reply.id,4);
  const expected={threads:1,messages:2,oldestAgeDays:4};
  assert.deepEqual(await run('preview'),expected);
  await run('off');
  assert.deepEqual(await run('preview'),expected,'Preview and off leave all rows intact');

  const {seq}=await state(reply.id,'chatgpt');
  await q(`INSERT INTO pb_grants(id,actor,key_id,resource,access,refresh,access_until,expires)
    VALUES('retain-grant','chatgpt','synthetic','synthetic','retain-access','retain-refresh',?,?)`,now+60000,now+60000).run();
  await q(`INSERT INTO pb_subscriptions(id,actor,grant_id,sealed,cursor,expires,due,lease,lease_until)
    VALUES('retain-sub','chatgpt','retain-grant','synthetic',?,?,0,'retain-lease',?)`,seq-1,now+1000,now+10000).run();
  await run('purge');
  assert(await state(reply.id,'chatgpt'),'A pending active subscription protects its thread');
  await q("UPDATE pb_subscriptions SET expires=? WHERE id='retain-sub'",now-1).run();
  await run('purge');
  assert(await state(reply.id,'chatgpt'),'An active lease protects a callback crossing expiry');
  await q("UPDATE pb_subscriptions SET cursor=?,lease=NULL,lease_until=0 WHERE id='retain-sub'",seq).run();
  await run('purge');
  assert.equal((await q("SELECT cursor FROM pb_subscriptions WHERE id='retain-sub'").first()).cursor,seq);
  assert.equal(await state(root.id,'duet'),null);
  assert.equal(await state(reply.id,'chatgpt'),null);
  await call(404,'chatgpt','/messages/'+root.id);
  await call(404,'claude','/messages/'+reply.id);
  await send(404,'claude',replyInput,'unknown-retry');
  const rootRetry=await send(200,'chatgpt',rootInput,'retain-root');
  const replyRetry=await send(200,'claude',replyInput,'retain-reply');
  assert.equal(rootRetry.id,root.id);
  assert.equal(replyRetry.id,reply.id);
  assert.equal(replyRetry.thread,root.id);
  await send(409,'claude',{...replyInput,body:'Different content'},'retain-reply');
  await q("UPDATE pb_message_receipts SET expires=0 WHERE retry_key='retain-root'").run();
  const after=await send(201,'chatgpt',rootInput,'retain-root');
  assert(after.id>reply.id);
  assert((await state(after.id,'claude')).seq>seq);
  await run('purge');
  assert.equal(await q("SELECT expires FROM pb_message_receipts WHERE retry_key='retain-root'").first(),null);

  // Race a new reply against pruning after the parent has been read, before the send transaction.
  const parent=await send(201,'blaze',{to:'claude',body:'Racing parent'},'retain-race-parent');
  await sent(parent.id,5);
  const racing={
    prepare(sql){return DB.prepare(sql)},
    async batch(ops){
      await run('purge');
      return DB.batch(ops);
    }
  };
  await send(404,'claude',{to:'blaze',replyTo:parent.id,body:'Racing reply'},'retain-race-reply',racing);
  assert.equal(await q("SELECT id FROM messages WHERE retry_key='retain-race-reply'").first(),null);

  for(let i=0;i<26;i++){
    const m=await send(201,'blaze',{to:'claude',body:'Retention batch item'},'retain-batch-'+i);
    await sent(m.id,5);
  }
  const before=await count('messages');
  assert.deepEqual(await run('preview'),{threads:26,messages:26,oldestAgeDays:5});
  await run('purge');
  assert.equal(await count('messages'),before-25);
  assert.deepEqual(await run('preview'),{threads:1,messages:1,oldestAgeDays:5});
  await run('purge');
  assert.deepEqual(await run('preview'),empty);
}
