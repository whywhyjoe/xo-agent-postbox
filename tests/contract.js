import {checkConnectors} from './connect.js';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';
import {generate,makeKey,stageChange} from '../scripts/keys.js';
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
  await checkAccounts(DB);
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

async function checkAccounts(DB){
  let provisioned=generate();
  for(const [id,name,type] of [
    ['research-dot','Research Dot','Dot'],['second-chatgpt','Second ChatGPT','ChatGPT'],
    ['second-duet','Second Duet','Duet'],['gemini','Gemini','Gemini']
  ])provisioned=stageChange(provisioned,'add',id,{name,type,length:96,alphabet:'base64url'});
  let {keys,secrets}=provisioned;
  secrets={...secrets,POSTBOX_ACCOUNTS:JSON.stringify({
    ...JSON.parse(secrets.POSTBOX_ACCOUNTS),duet:{name:'Review mailbox',type:'Duet',address:'duet-review'}
  })};
  provisioned={keys,secrets};
  const call=(key,path,method='GET',body,retryKey)=>worker.fetch(new Request('https://postbox.invalid'+path,{
    method,headers:{Authorization:'Bearer '+key,'Content-Type':'application/json',...(retryKey?{'Idempotency-Key':retryKey}:{})},body:JSON.stringify(body)
  }),{DB,...secrets});
  assert.throws(()=>makeKey(31,'hex'));assert.throws(()=>makeKey(513,'hex'));
  assert.throws(()=>makeKey(64,'invalid'));assert.match(makeKey(128,'alphanumeric'),/^pb_[A-Za-z0-9]{128}$/);
  const legacy=await call(keys.duet,'/me').then(r=>r.json());
  assert.equal(legacy.name,'Review mailbox');assert.equal(legacy.address,'duet-review');assert.equal(legacy.id,'duet');
  assert.throws(()=>stageChange(provisioned,'add','duet-review',{name:'Collision',type:'Duet'}));
  const directory=await call(keys.gemini,'/accounts').then(r=>r.json());
  assert.equal(directory.accounts.filter(a=>a.type==='Duet').length,2);
  assert.equal(directory.accounts.filter(a=>a.type==='Dot').length,2);
  assert(directory.accounts.every(a=>!('digest'in a)&&!('key'in a)));
  assert.equal((await call(keys['research-dot'],'/me')).status,200);
  const metadata=await worker.fetch(new Request('https://postbox.invalid/.well-known/oauth-protected-resource/mcp/second-chatgpt'),{DB,...secrets});
  assert.equal(metadata.status,200);
  const rpc=async (key,id,method,params={})=>call(key,'/mcp/'+id,'POST',{jsonrpc:'2.0',id:1,method,params});
  assert.equal((await rpc(keys.duet,'second-duet','ping')).status,401);
  const tools=await rpc(keys.gemini,'gemini','tools/list').then(r=>r.json());
  assert(tools.result.tools.some(t=>t.name==='accounts'));
  const mail=await rpc(keys.gemini,'gemini','tools/call',{name:'send',arguments:{key:'synthetic-gemini',to:'second-duet',cc:['research-dot'],body:'Synthetic only'}}).then(r=>r.json());
  const sent=JSON.parse(mail.result.content[0].text);
  assert(sent.id);
  assert.equal((await call(keys['second-duet'],'/messages/'+sent.id)).status,200);
  assert.equal((await call(keys.duet,'/messages/'+sent.id)).status,404);
  const payload={to:'duet-review',body:'Synthetic legacy alias test'};
  const viaAlias=await call(keys.gemini,'/messages','POST',payload);
  assert.equal(viaAlias.status,201);
  const aliasMail=await viaAlias.json();
  const viaOld=await call(keys.gemini,'/messages?box=sent&to=duet').then(r=>r.json());
  const viaNew=await call(keys.gemini,'/messages?box=sent&to=duet-review').then(r=>r.json());
  assert.deepEqual(viaNew,viaOld);assert.equal(viaNew[0].id,aliasMail.id);
  assert.equal((await call(keys.duet,'/messages/'+aliasMail.id)).status,200);
  assert.equal((await call(keys['second-duet'],'/messages/'+aliasMail.id)).status,404);
  assert.equal((await call(keys.gemini,'/messages','POST',{...payload,cc:['duet']})).status,400);
  assert.equal((await call(keys.duet,'/messages','POST',{to:'duet-review',body:'Self'})).status,400);
  const aliasRotation=stageChange(provisioned,'rotate','duet-review',{length:96,alphabet:'hex'});
  assert.notEqual(aliasRotation.keys.duet,provisioned.keys.duet);
  assert.equal(aliasRotation.keys['second-duet'],provisioned.keys['second-duet']);
  const old=keys['second-duet'],other=keys.gemini;
  ({keys,secrets}=stageChange({keys,secrets},'rotate','second-duet',{length:128,alphabet:'alphanumeric'}));
  assert.equal((await call(old,'/me')).status,401);
  assert.equal((await call(other,'/me')).status,200);
  assert.equal((await call(keys['second-duet'],'/messages/'+sent.id)).status,200);
  const probe={to:'second-duet',cc:['research-dot'],body:'Retry after deactivation'};
  const first=await call(keys.gemini,'/messages','POST',probe,'disabled-retry');
  assert.equal(first.status,201);const receipt=await first.json();
  const digests=JSON.parse(secrets.POSTBOX_KEYS);
  delete digests['second-duet'];secrets={...secrets,POSTBOX_KEYS:JSON.stringify(digests)};
  const dir=await call(keys.gemini,'/accounts').then(r=>r.json());
  assert.equal(dir.accounts.find(a=>a.id==='second-duet').enabled,false);
  assert.equal((await call(keys['second-duet'],'/me')).status,401);
  assert.equal((await call(keys.gemini,'/messages','POST',probe,'new-send')).status,400);
  const retry=await call(keys.gemini,'/messages','POST',probe,'disabled-retry');
  assert.equal(retry.status,200);assert.deepEqual(await retry.json(),receipt);
  assert.equal((await call(keys.gemini,'/messages','POST',{...probe,body:'changed'},'disabled-retry')).status,409);
  const reprovisioned=stageChange({keys,secrets},'rotate','second-duet');
  ({keys,secrets}=reprovisioned);
  assert.equal((await call(keys['second-duet'],'/me')).status,200);
  const metadataMap=JSON.parse(secrets.POSTBOX_ACCOUNTS);
  metadataMap['research-dot'].enabled=false;
  secrets={...secrets,POSTBOX_ACCOUNTS:JSON.stringify(metadataMap)};
  assert.throws(()=>stageChange({keys,secrets},'rotate','research-dot'));
  const ccRetry=await call(keys.gemini,'/messages','POST',probe,'disabled-retry');
  assert.equal(ccRetry.status,200);assert.deepEqual(await ccRetry.json(),receipt);
  assert.equal((await call(keys.gemini,'/messages','POST',probe,'new-cc-send')).status,400);
  const denied=await Promise.all(['second-duet','unregistered'].map(id=>rpc('pb_'+'0'.repeat(64),id,'ping')));
  assert.deepEqual(denied.map(r=>r.status),[401,401]);
  assert.equal(denied[0].headers.get('WWW-Authenticate'),denied[1].headers.get('WWW-Authenticate'));
  assert.deepEqual(await denied[0].json(),await denied[1].json());
}
