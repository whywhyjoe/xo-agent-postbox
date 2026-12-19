import {checkConnectors} from './connect.js';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';
import {generate} from '../scripts/keys.js';
import {smoke,workerOrigin} from '../scripts/smoke.js';
import {randomBytes,createHash} from 'node:crypto';

export async function verify(DB){
  const actors=['chatgpt','blaze','claude','duet'];
  const keys=Object.fromEntries(actors.map(a=>[a,'pb_'+randomBytes(32).toString('hex')]));
  const env={DB,POSTBOX_KEYS:JSON.stringify(Object.fromEntries(actors.map(a=>[a,createHash('sha256').update(keys[a]).digest('hex')])))};
  async function call(actor,path,method='GET',body,key){
    const headers={'Content-Type':'application/json'};
    if(actor)headers.Authorization='Bearer '+(keys[actor]??actor);
    if(key)headers['Idempotency-Key']=key;
    const res=await worker.fetch(new Request('https://postbox.invalid'+path,{method,headers,body:typeof body==='string'?body:JSON.stringify(body)}),env);
    assert.match(res.headers.get('cache-control'),/no-store/);
    return {code:res.status,value:await res.json(),headers:res.headers};
  }
  async function expect(code,...args){
    const r=await call(...args);assert.equal(r.code,code,args[0]+' '+args[1]+' '+JSON.stringify(r.value).slice(0,160));return r.value;
  }
  const get=(a,p)=>expect(200,a,p);
  const send=(a,m,k)=>expect(201,a,'/messages','POST',m,k);
  const set=(a,id,status)=>expect(200,a,'/messages/'+id,'PATCH',{status});
  assert.deepEqual(await get(null,'/health'),{ok:true});
  await expect(401,null,'/messages');
  await expect(401,'pb_'+'1'.repeat(64),'/messages');
  for(const a of actors){
    assert.equal((await get(a,'/me')).actor,a);
    assert.deepEqual(await get(a,'/messages'),[]);
  }
  const root={to:'claude',cc:['duet'],subject:'Test 100%',priority:'high',project:'pilot',body:'Hello, 🌙',
    data:{arbitrary:{nested:[1,'x',null]},account:"O'Brien",amount:42,flag:true},attachments:[{url:'https://example.org/test'}]};
  for(const change of [{from:'duet'},{status:'done'},{thread:1},{to:'outsider'},{body:'  '},{cc:['claude']},
    {cc:['chatgpt']},{attachments:[{url:'javascript:void(0)'}]},{data:[]},{priority:'bogus'}]){
    await expect(400,'chatgpt','/messages','POST',{...root,...change});
  }
  await expect(400,'chatgpt','/messages','POST','{');
  await expect(413,'chatgpt','/messages','POST',{...root,body:'😃'.repeat(16000)});
  const m=await send('chatgpt',root,'first');
  assert.equal(m.thread,m.id);
  const item='/messages/'+m.id;
  assert.equal((await get('claude',item)).status,'unread');
  assert.deepEqual((await get('claude',item)).data,root.data);
  assert.deepEqual((await get('duet',item)).attachments,root.attachments);
  assert.equal((await get('chatgpt',item)).status,null);
  await expect(404,'blaze',item);
  await expect(404,'blaze',item,'PATCH',{status:'done'});
  await expect(404,'chatgpt',item,'PATCH',{status:'done'});
  assert.deepEqual(await get('blaze','/messages?box=all&to=claude'),[]);
  assert.deepEqual(await get('blaze','/threads/'+m.id),[]);
  assert.equal((await get('chatgpt','/messages?box=sent&to=duet')).length,1);
  const matches='/messages?to=claude&from=chatgpt&project=pilot&priority=high&status=unread&data.account=O%27Brien&data.amount=42&data.flag=true&q=100%25&since='+encodeURIComponent(m.sent);
  const [compact]=await get('claude',matches);
  assert.equal(compact.id,m.id);assert(!('data' in compact));
  assert(!('body' in (await get('claude','/messages?view=summary'))[0]));
  assert.deepEqual(await get('claude','/messages?until='+encodeURIComponent(m.sent)),[]);
  assert.deepEqual(await get('claude','/messages?q='+encodeURIComponent("' OR 1=1 --")),[]);
  for(const query of ['to=unknown','invalid=1','data.x%27=a','limit=51','since=2026-02-30','view=raw','limit=1&limit=2'])await expect(400,'claude','/messages?'+query);
  await set('duet',m.id,'read');
  assert.equal((await get('duet','/messages?status=open')).length,1);
  assert.equal((await get('claude',item)).status,'unread');
  assert.deepEqual(await expect(200,'chatgpt','/messages','POST',root,'first'),m);
  await expect(409,'chatgpt','/messages','POST',{...root,body:'altered'},'first');
  const reply={to:'chatgpt',body:'Hello back',replyTo:m.id};
  await expect(404,'blaze','/messages','POST',reply);
  await expect(400,'claude','/messages','POST',{...reply,to:'blaze'});
  const replies=await Promise.all([1,2].map(()=>call('claude','/messages','POST',reply,'repeat')));
  assert.deepEqual(replies.map(x=>x.code).sort(),[200,201]);
  assert.deepEqual(replies[0].value,replies[1].value);
  assert.equal((await get('claude',item)).status,'done');
  assert.equal((await get('duet',item)).status,'read');
  assert.equal((await get('duet','/threads/'+m.id)).length,1);
  assert.equal((await get('chatgpt','/threads/'+m.id)).length,2);
  await set('claude',m.id,'unread');
  await expect(200,'claude','/messages','POST',reply,'repeat');
  assert.equal((await get('claude',item)).status,'unread');
  const last=await send('chatgpt',{to:'claude',body:'Received',replyTo:replies[0].value.id});
  assert.equal(last.thread,m.id);
  assert.equal((await get('claude','/messages/'+last.id)).project,'pilot');
  const page=await call('claude','/messages?limit=1');
  assert.equal(page.value[0].id,last.id);
  assert.equal((await get('claude','/messages?before='+page.headers.get('X-Next-Before')))[0].id,m.id);
  const th=await call('chatgpt','/threads/'+m.id+'?limit=2');
  assert.equal((await get('chatgpt','/threads/'+m.id+'?after='+th.headers.get('X-Next-After')))[0].id,last.id);
  await send('blaze',{to:'duet',body:'Check'},'first');
  assert.equal((await get('duet','/messages?status=unread'))[0].from,'blaze');
  // This is the only signal a later notification adapter needs.
  const events=(await DB.prepare('SELECT seq,message_id,recipient FROM deliveries ORDER BY seq').all()).results;
  assert.equal(events.length,5);
  assert.equal(new Set(events.map(e=>e.seq)).size,5);
  assert.deepEqual(events.filter(e=>e.message_id===m.id).map(e=>e.recipient),['claude','duet']);
  // Simulate a failed delivery and check the entire write rolls back.
  await DB.prepare("CREATE TRIGGER force_failure BEFORE INSERT ON deliveries WHEN NEW.recipient='blaze' BEGIN SELECT RAISE(ABORT,'injected failure'); END").run();
  await expect(500,'duet','/messages','POST',{to:'blaze',body:'rollback'},'rollback');
  assert.deepEqual(await get('duet','/messages?box=sent'),[]);
  assert.deepEqual(await get('blaze','/messages'),[]);
  await DB.prepare('DROP TRIGGER force_failure').run();
  await send('duet',{to:'blaze',body:'rollback'},'rollback');
  assert.equal((await get('blaze','/messages')).length,1);
  await localSmoke(DB);
  await checkConnectors(DB);
}

const {keys,secrets}=generate();
const name='postbox-pilot';
const origin=workerOrigin('https://postbox-pilot.example.workers.dev',name);
assert.throws(()=>workerOrigin('https://postbox-pilot.example.workers.dev.attacker.invalid',name));
assert.throws(()=>workerOrigin('https://another.example.workers.dev',name));
assert.throws(()=>workerOrigin('http://postbox-pilot.example.workers.dev',name));
export async function localSmoke(DB){
  await smoke(origin,keys,(url,opts)=>worker.fetch(new Request(url,opts),{DB,...secrets}));
}
