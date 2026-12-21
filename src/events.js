import {query,random,hex,sha,keyId,secret} from './auth.js';
import {validateModes} from './modes.js';

const name='message.created';
// Keep inactive rows briefly so a renewal spanning expiry can still compare
// its snapshot after verification. Unsubscribe always removes the row at once.
const cleanupGrace=120000;
const clock="max(?,CAST(unixepoch('subsec')*1000 AS INTEGER))";
// Both arrivals and served subscriptions join the tail, even within one millisecond.
const nextOrder='(SELECT coalesce(max(service_order),0)+1 FROM pb_subscriptions)';
const enc=new TextEncoder();
const encode=b=>btoa(String.fromCharCode(...new Uint8Array(b)));
const decode=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const object=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false});
export const definition={name,description:'New delivery to the connected Postbox inbox. Fetch the message by ID.',
  delivery:['webhook'],inputSchema:object({}),
  payloadSchema:object({message_id:{type:'integer'},recipient:{type:'string'}},['message_id','recipient'])};

function destination(value){
  if(typeof value!=='string'||value.length>4096)return false;
  try{
    const url=new URL(value);
    return url.origin==='https://connectors.api.openai.com'&&
      !url.username&&!url.password&&!url.hash&&url.protocol==='https:';
  }catch{return false}
}
function signingKey(value){
  if(typeof value!=='string'||!/^whsec_[A-Za-z0-9+/]{32,86}={0,2}$/.test(value))throw Error();
  const key=decode(value.slice(6));
  if(key.length<24||key.length>64)throw Error();
  return key;
}
async function seal(env,actor,id,value){
  const open=typeof value==='string';
  const bytes=open?decode(value):null;
  const iv=open?bytes.slice(0,12):crypto.getRandomValues(new Uint8Array(12));
  const digest=secret(env,actor);
  if(!digest)throw Error('Mailbox disabled');
  const key=await crypto.subtle.importKey('raw',await sha('postbox:webhook:v1:'+digest),'AES-GCM',false,['encrypt','decrypt']);
  const opts={name:'AES-GCM',iv,additionalData:enc.encode(id)};
  if(open)return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt(opts,key,bytes.slice(12))));
  const cipher=await crypto.subtle.encrypt(opts,key,enc.encode(JSON.stringify(value)));
  return encode([...iv,...new Uint8Array(cipher)]);
}
async function post(config,id,data){
  if(!destination(config.url))throw Error();
  const event=data.eventId||'verify_'+random(),time=String(Math.floor(Date.now()/1000));
  const body=JSON.stringify(data),input=enc.encode(event+'.'+time+'.'+body);
  const keys=[config.secret];
  if(config.until>Date.now())keys.push(config.previous);
  const signatures=[];
  for(const s of keys){
    const k=await crypto.subtle.importKey('raw',signingKey(s),{name:'HMAC',hash:'SHA-256'},false,['sign']);
    signatures.push('v1,'+encode(await crypto.subtle.sign('HMAC',k,input)));
  }
  return fetch(config.url,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(4500),body,headers:{
    'Content-Type':'application/json','webhook-id':event,'webhook-timestamp':time,
    'webhook-signature':signatures.join(' '),'X-MCP-Subscription-Id':id}});
}
function matches(a,b){
  if(typeof b!=='string'||a.length!==b.length)return false;
  let diff=0;
  for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);
  return diff===0;
}
export async function subscription(method,p,env,actor,grant){
  const d=p.delivery,args=p.arguments===undefined?{}:p.arguments;
  const invalid={error:{code:-32602,message:'Invalid subscription parameters'}};
  const conflict={error:{code:-32000,message:'Subscription changed. Retry the request.',data:{retryable:true}}};
  if(p.name!==name||!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).length||
    d?.mode!=='webhook'||!destination(d.url)||p.cursor!=null)return invalid;
  const id='sub_'+await hex(JSON.stringify([actor,name,d.url]));
  if(method==='events/unsubscribe'){
    await query(env,'DELETE FROM pb_subscriptions WHERE id=? AND grant_id=?',id,grant.id).run();
    return {result:{}};
  }
  try{signingKey(d.secret)}catch{return invalid}
  const ttl=p.ttlMs??86400000;
  if(!Number.isSafeInteger(ttl)||ttl<1)return invalid;
  const now=Date.now();
  // A new owner must never inherit a dead lease, a delivery cursor, or an old signing secret.
  await query(env,`DELETE FROM pb_subscriptions WHERE id=? AND actor=? AND
    ((expires<=? AND grant_id<>?) OR NOT EXISTS (SELECT 1 FROM pb_grants g WHERE g.id=pb_subscriptions.grant_id
      AND g.actor=? AND g.key_id=? AND g.expires>?))`,id,actor,now,grant.id,actor,await keyId(env,actor),now).run();
  const row=await query(env,'SELECT * FROM pb_subscriptions WHERE id=?',id).first();
  if(row&&row.grant_id!==grant.id)return invalid;
  const old=row&&row.expires>now?await seal(env,actor,id,row.sealed):null;
  const config={url:d.url,secret:d.secret,verified:old?.verified};
  if(!old||now-old.verified>3600000||old.secret!==d.secret){
    try{
      const challenge=random();
      const res=await post(config,id,{type:'verification',challenge});
      if(!res.ok||!matches(challenge,(await res.json()).challenge))throw Error();
      config.verified=Date.now();
    }catch(e){
      return {error:{code:-32015,message:'Callback verification failed',data:{reason:e.name==='TimeoutError'?'timeout':'challenge_failed'}}};
    }
  }
  const fresh=await seal(env,actor,id,config);
  if(old&&old.secret!==d.secret)Object.assign(config,{previous:old.secret,until:Date.now()+300000});
  else if(old?.until>Date.now())Object.assign(config,{previous:old.previous,until:old.until});
  const renewed=config.previous?await seal(env,actor,id,config):fresh;
  // Decide expiry and read the delivery high-water mark in the same D1 statement.
  // A slow verification must not overwrite a concurrent renewal or unsubscribe.
  const latest='(SELECT coalesce(max(seq),0) FROM deliveries WHERE recipient=?)';
  const duration=Math.min(ttl,86400000);
  const saved=row
    ?await query(env,`UPDATE pb_subscriptions SET
        sealed=CASE WHEN expires>checked THEN ? ELSE ? END,
        cursor=CASE WHEN expires>checked THEN cursor ELSE max(cursor,${latest}) END,
        lease=CASE WHEN expires>checked THEN lease ELSE NULL END,
        lease_until=CASE WHEN expires>checked THEN lease_until ELSE 0 END,
        tries=CASE WHEN expires>checked THEN tries ELSE 0 END,
        due=CASE WHEN expires>checked THEN due ELSE 0 END,
        outcome=CASE WHEN expires>checked THEN outcome END,
        accepted_at=CASE WHEN expires>checked THEN accepted_at END,
        terminal_at=CASE WHEN expires>checked THEN terminal_at END,
        expires=min(?,checked+?)
      FROM (SELECT ${clock} AS checked)
      WHERE id=? AND grant_id=? AND sealed=? AND ?>checked RETURNING expires`,
      renewed,fresh,actor,grant.expires,duration,Date.now(),id,grant.id,row.sealed,grant.expires).first()
    :await query(env,`INSERT INTO pb_subscriptions(id,actor,grant_id,sealed,cursor,expires,due,service_order)
      SELECT ?,?,?,?,${latest},min(g.expires,checked+?),0,${nextOrder}
      FROM pb_grants g CROSS JOIN (SELECT ${clock} AS checked)
      WHERE g.id=? AND g.actor=? AND g.expires>checked
      ON CONFLICT(id) DO NOTHING RETURNING expires`,
      id,actor,grant.id,fresh,actor,duration,Date.now(),grant.id,actor).first();
  if(saved)return {result:{id,refreshBefore:new Date(saved.expires).toISOString(),cursor:null,truncated:false}};
  // A concurrent writer can win either the first insert or the guarded update.
  // Never reinsert a missing row here. A deliberate unsubscribe must win.
  const current=await query(env,'SELECT grant_id FROM pb_subscriptions WHERE id=?',id).first();
  if(current)return current.grant_id===grant.id?conflict:invalid;
  return row&&Date.now()>=row.expires+cleanupGrace?conflict:invalid;
}

// The mailbox is the queue. A failed callback never changes mail status or blocks the send.
export async function drain(env,cleanup=false){
  let ready;
  try{
    ready=await readySubscriptions(env,cleanup);
  }catch(error){
    if(!/no such (?:table: (?:main\.)?pb_dispatch_gone|index: pb_service_order|column: d\.notify)\b/i.test(error.message))throw error;
    console.warn('Postbox callbacks deferred. Apply pending migrations.');
    return;
  }
  if(!ready.length)return;
  // Share a bounded amount of work across subscriptions. Never end the invocation
  // with another subscription still sending or writing its checkpoint.
  const budget=Math.min(9,Math.floor(10/ready.length));
  const outcomes=await Promise.allSettled(ready.map(row=>deliver(env,row.id,budget)));
  const failures=outcomes.filter(r=>r.status==='rejected').map(r=>r.reason);
  if(failures.length)throw new AggregateError(failures,'Postbox delivery incomplete. Retry on next trigger.');
}
async function readySubscriptions(env,cleanup){
  const now=Date.now();
  if(cleanup)await env.DB.batch([
    ...['pb_subscriptions','pb_codes','pb_grants'].map(table=>
      query(env,'DELETE FROM '+table+' WHERE expires<=?',table==='pb_subscriptions'?now-cleanupGrace:now)),
    query(env,'DELETE FROM pb_dispatch_gone WHERE observed_at<=?',now-86400000)
  ]);
  validateModes(env);
  if(env.POSTBOX_DISPATCH==='paused')return [];
  // Resolve the decision column before claiming a lease on a partial upgrade.
  const ready=await query(env,`SELECT s.id FROM pb_subscriptions s INDEXED BY pb_service_order
    WHERE expires>? AND due<=? AND lease_until<=? AND EXISTS
    (SELECT d.notify FROM deliveries d WHERE recipient=s.actor AND seq>s.cursor) ORDER BY service_order LIMIT 4`,now,now,now).all();
  return ready.results;
}
async function deliver(env,id,budget){
  const lease=random(),now=Date.now();
  const s=await query(env,`UPDATE pb_subscriptions SET lease=?,lease_until=?,service_order=${nextOrder}
    WHERE id=? AND expires>? AND lease_until<=? AND due<=? RETURNING *`,lease,now+30000,id,now,now,now).first();
  if(!s)return;
  const key=await keyId(env,s.actor);
  const grant=await query(env,'SELECT key_id FROM pb_grants WHERE id=? AND actor=? AND expires>?',s.grant_id,s.actor,now).first();
  if(!grant||grant.key_id!==key)
    return query(env,`DELETE FROM pb_subscriptions WHERE id=? AND lease=? AND lease_until>${clock}`,id,lease,Date.now()).run();
  // Test both clocks in the write itself. A late callback can outlive its
  // grant or lease even if no other invocation has claimed the subscription.
  const valid=`id=? AND lease=? AND expires>checked AND lease_until>checked
    AND EXISTS (SELECT 1 FROM pb_grants g WHERE g.id=pb_subscriptions.grant_id
      AND g.actor=pb_subscriptions.actor AND g.key_id=? AND g.expires>checked)`;
  let tries=s.tries;
  // Read again after each callback to pick up messages which arrived under this lease.
  for(let i=0;i<budget&&Date.now()<now+21000;i++){
    const row=await query(env,`SELECT d.seq,d.message_id,d.notify,m.sent,s.sealed,s.expires,s.lease_until
      FROM pb_subscriptions s CROSS JOIN (SELECT ${clock} AS checked)
      JOIN pb_grants g ON g.id=s.grant_id AND g.actor=s.actor AND g.expires>checked AND g.key_id=?
      JOIN deliveries d ON d.recipient=s.actor AND d.seq>s.cursor JOIN messages m ON m.id=d.message_id
      WHERE s.id=? AND s.lease=? AND s.expires>checked AND s.lease_until>checked
      ORDER BY d.seq LIMIT 1`,Date.now(),key,id,lease).first();
    if(!row)break;
    let outcome='suppressed';
    if(row.notify!=='thread'&&row.notify!=='recipient'){
      let config;
      try{config=await seal(env,s.actor,id,row.sealed)}
      catch{
        // Keep the cursor. Signal once, then probe at most once per cron interval
        // until a valid configuration is available or this subscription expires.
        await query(env,`UPDATE pb_subscriptions SET lease=NULL,lease_until=0,due=checked+300000,
          outcome='configuration' FROM (SELECT ${clock} AS checked) WHERE ${valid}`,
          Date.now(),id,lease,key).run();
        if(s.outcome!=='configuration')throw Error('Cannot open subscription settings.');
        return;
      }
      if(Date.now()>=Math.min(row.expires,row.lease_until))break;
      let status=0;
      try{
        const res=await post(config,id,{eventId:'evt_'+id.slice(4)+'_'+row.seq,name,timestamp:row.sent,
          data:{message_id:row.message_id,recipient:s.actor},cursor:null});
        status=res.status;
        await res.body?.cancel();
      }catch{}
      if(status>=200&&status<300)outcome='accepted';
      else if(status===410)outcome='gone';
      else if(status===413)outcome='oversize';
      else outcome=++tries<6?'retry':'exhausted';
    }
    if(outcome==='retry'){
      await query(env,`UPDATE pb_subscriptions SET lease=NULL,lease_until=0,due=checked+?,tries=?,outcome='retry'
        FROM (SELECT ${clock} AS checked) WHERE ${valid}`,
        30000*2**(tries-1),tries,Date.now(),id,lease,key).run();
      return;
    }
    // The 410 trigger records the outcome and removes this subscription atomically.
    const saved=await query(env,`UPDATE pb_subscriptions SET cursor=?,tries=0,outcome=?,
      accepted_at=CASE WHEN ?='accepted' THEN checked ELSE accepted_at END,
      terminal_at=CASE WHEN ? IN ('gone','oversize','exhausted') THEN checked ELSE terminal_at END
      FROM (SELECT ${clock} AS checked) WHERE ${valid} RETURNING cursor`,
      row.seq,outcome,outcome,outcome,Date.now(),id,lease,key).first();
    if(!saved||outcome==='gone')return;
    tries=0;
  }
  await query(env,`UPDATE pb_subscriptions SET lease=NULL,lease_until=0,due=0
    FROM (SELECT ${clock} AS checked) WHERE ${valid}`,Date.now(),id,lease,key).run();
}
