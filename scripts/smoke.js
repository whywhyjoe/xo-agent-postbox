import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';

export function workerOrigin(value,name){
  const u=new URL(value);
  if(u.protocol!=='https:'||u.port||u.username||u.password||u.search||u.hash||u.pathname!=='/'||
    u.hostname.split('.')[0]!==name||!/^postbox-pilot(?:-[a-z0-9]+)?\.[a-z0-9-]+\.workers\.dev$/.test(u.hostname))
    throw Error('Expected the exact private pilot Worker origin from Wrangler, with no path, query or credentials.');
  return u.origin;
}
export async function smoke(origin,keys,request=fetch){
  const tag=randomUUID();
  const check=(ok,label)=>{if(!ok)throw Error('Smoke check failed: '+label)};
  const call=async(a,path,method='GET',payload,key,code=200)=>{
    const headers={};
    if(a)headers.Authorization='Bearer '+keys[a];
    if(payload)headers['Content-Type']='application/json';
    if(key)headers['Idempotency-Key']=key;
    const response=await request(origin+path,{method,headers,body:JSON.stringify(payload),redirect:'error',signal:AbortSignal.timeout(15000)});
    check(response.status===code,method+' '+path+' returned '+response.status);
    return response.json();
  };
  await call(null,'/messages','GET',undefined,undefined,401);
  const dot=Object.hasOwn(keys,'blaze')?'blaze':'dot';
  for(const actor of ['chatgpt',dot,'claude','duet']){
    check((await call(actor,'/me')).actor===actor,'wrong actor');
  }
  for(const [from,to,other] of [['chatgpt','claude','duet'],[dot,'duet','chatgpt']]){
    const message={to,body:'Synthetic ping',project:'postbox-smoke',data:{probe:tag}};
    const first=await call(from,'/messages','POST',message,tag,201);
    const retry=await call(from,'/messages','POST',message,tag);
    check(retry.id===first.id,'duplicate');
    await call(other,'/messages/'+first.id,'GET',undefined,undefined,404);
    const inbox=await call(to,'/messages?status=unread&data.probe='+tag);
    check(inbox.length===1&&inbox[0].id===first.id,'delivery');
    const reply=await call(to,'/messages','POST',{to:from,replyTo:first.id,body:'Synthetic pong'},tag+'-reply',201);
    const thread=await call(from,'/threads/'+first.thread);
    check(thread.length===2&&thread[1].id===reply.id,'thread');
    check((await call(to,'/messages/'+first.id)).status==='done','reply closure');
    await call(from,'/messages/'+reply.id,'PATCH',{status:'done'});
  }
  console.log('PASS: both synthetic round trips, authorization, duplicate suppression, filters and threads.');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const {name}=JSON.parse(readFileSync('wrangler.json'));
  const origin=workerOrigin(process.argv[2],name);
  await smoke(origin,JSON.parse(readFileSync('.local/clients.json')));
}
