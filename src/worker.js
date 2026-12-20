import {oauth} from './auth.js';
import {googleGrant, googleMcpPath, googleOAuth, googleOAuthPath, googleUnauthorized} from './google-oauth.js';
import {registry,publicAccount,managedAccount,keyPattern,resolveAccount,accountId} from './accounts.js';
import {mcp} from './mcp.js';
import {drain} from './events.js';
import {runRetention} from './retention.js';
import {delivery} from './notifications.js';
import {describe,withDescriptions} from './descriptions.js';

// Postbox. One credential per assistant, independent of any future notification transport.
function accounts(env){try{return registry(env)}catch{throw new Problem(503,'Invalid mailbox configuration.')}}
const maxBytes = 48 * 1024;
const encoder = new TextEncoder();
const common = {'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
const respond = (data,status=200,extra={}) => Response.json(data,{status,headers:{...common,...extra}});
class Problem extends Error {
  constructor(status,message){ super(message); this.status=status; }
}
function check(value,message,status=400){ if(!value) throw new Problem(status,message); }
const object = v => v !== null && typeof v==='object' && !Array.isArray(v);
const text = (v,max) => typeof v==='string' && v.trim().length>0 && v.length<=max;
function number(v){
  check(/^[1-9]\d*$/.test(String(v)) && Number.isSafeInteger(Number(v)),'Expected a positive integer.');
  return Number(v);
}
async function hash(s){
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(s)));
  return Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
}
async function identify(req,db,configured){
  const key=req.headers.get('Authorization')?.match(/^Bearer (.+)$/i)?.[1];
  check(key&&keyPattern.test(key),'Unauthorized',401);
  const digest=await hash(key);
  const actor=[...configured.values()].find(a=>a.digest===digest)
    ?? managedAccount(await stmt(db,'SELECT id,name,type,digest FROM pb_accounts WHERE digest=?',digest).first());
  check(actor,'Unauthorized',401);
  check(actor===configured.get(actor.id)||!configured.has(actor.id),'Unauthorized',401);
  return actor;
}
async function read(req){
  check(req.headers.get('content-type')?.split(';')[0].trim().toLowerCase()==='application/json','Use application/json.',415);
  check(req.body,'JSON body required.');
  const reader=req.body.getReader(), bytes=new Uint8Array(maxBytes);
  let used=0;
  for(;;){
    const {done,value}=await reader.read();
    if(done) break;
    if(used+value.length>maxBytes){ await reader.cancel(); throw new Problem(413,'Maximum message size is 48 KiB.'); }
    bytes.set(value,used); used+=value.length;
  }
  let data;
  try { data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,used))); }
  catch { throw new Problem(400,'Invalid JSON.'); }
  check(object(data),'Expected a JSON object.');
  return data;
}
function attachmentsValid(items){
  return Array.isArray(items) && items.length<=10 && items.every(item=>{
    if(!object(item)||!text(item.url,2048)||!Object.keys(item).every(k=>['name','url'].includes(k))) return false;
    if(item.name!==undefined && !text(item.name,256)) return false;
    try { const u=new URL(item.url); return u.protocol==='https:' && !u.username && !u.password; }
    catch { return false; }
  });
}
function message(r){
  return {id:r.id,thread:r.root??r.id,replyTo:r.reply_to,from:r.sender,to:r.recipient,
    cc:JSON.parse(r.cc),sent:r.sent,status:r.status??null,subject:r.subject,project:r.project,
    priority:r.priority,body:r.body,data:JSON.parse(r.data),attachments:JSON.parse(r.attachments)};
}
function shape(r,view){
  const m=message(r);
  if(view==='full')return m;
  delete m.attachments; delete m.data;
  if(view==='summary')delete m.body;
  return Object.fromEntries(Object.entries(m).filter(([k,v])=>v!=null && !(k==='cc'&&!v.length) && !(k==='priority'&&v==='normal')));
}
function stmt(db,sql,...values){return db.prepare(sql).bind(...values);}
const isDigest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const configuredDigest=(env,digest)=>Object.values(JSON.parse(env.POSTBOX_KEYS)).includes(digest);
async function directory(db,configured){
  const result=new Map(configured);
  const {results}=await stmt(db,'SELECT id,name,type FROM pb_accounts ORDER BY id').all();
  for(const row of results){
    if(configured.has(row.id))continue;
    check(!resolveAccount(configured,row.id),'Invalid mailbox configuration.',503);
    result.set(row.id,managedAccount(row));
  }
  return result;
}
async function register(req,db,actor,configured,env){
  const enrollmentKey=req.headers.get('X-Postbox-Enrollment-Key');
  check(isDigest(env.POSTBOX_ENROLLMENT_DIGEST)&&enrollmentKey&&/^pe_[a-f0-9]{64}$/.test(enrollmentKey)&&
    (await hash(enrollmentKey))===env.POSTBOX_ENROLLMENT_DIGEST,'Account enrollment is closed or unauthorized.',403);
  check(configured.has(actor.id),'An existing provisioned account must authorize enrollment.',403);
  const {id,name,type,digest,...extra}=await read(req);
  check(typeof id==='string'&&accountId.test(id)&&text(name,120)&&text(type,40)&&isDigest(digest)&&!Object.keys(extra).length,'Expected id, name, type and key digest.');
  check(!resolveAccount(configured,id)&&!configuredDigest(env,digest),'Account address or key is already in use.',409);
  const inserted=await stmt(db,`INSERT INTO pb_accounts(id,name,type,digest,enrolled_by)
    VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING id`,id,name.trim(),type.trim(),digest,actor.id).first();
  if(!inserted){
    const existing=await stmt(db,'SELECT id FROM pb_accounts WHERE id=? AND name=? AND type=? AND digest=? AND enrolled_by=?',
      id,name.trim(),type.trim(),digest,actor.id).first();
    check(existing,'Account address or key is already in use.',409);
  }
  return respond(publicAccount(managedAccount({id,name:name.trim(),type:type.trim()})),inserted?201:200);
}
async function rename(req,db,actor,configured){
  check(!configured.has(actor.id),'This account name is managed by the owner.',403);
  const {name,...extra}=await read(req);
  check(text(name,120)&&!Object.keys(extra).length,'Expected a display name.');
  const changed=await stmt(db,'UPDATE pb_accounts SET name=? WHERE id=? AND digest=? RETURNING id,name,type',
    name.trim(),actor.id,actor.digest).first();
  check(changed,'Account credential changed. Retry with the current key.',409);
  return respond(publicAccount(managedAccount(changed)));
}
async function rotate(req,db,actor,configured,env){
  check(!configured.has(actor.id),'This key is managed by the owner.',403);
  const {digest,...extra}=await read(req);
  check(isDigest(digest)&&!Object.keys(extra).length,'Expected a new key digest.');
  check(digest!==actor.digest&&!configuredDigest(env,digest),'The new key must be unique.',409);
  const changed=await stmt(db,`UPDATE pb_accounts SET digest=? WHERE id=? AND digest=?
    AND NOT EXISTS(SELECT 1 FROM pb_accounts WHERE digest=?) RETURNING id,name,type`,digest,actor.id,actor.digest,digest).first();
  check(changed,'Key already changed or in use.',409);
  return respond(publicAccount(managedAccount(changed)));
}
const visible='SELECT m.*,d.status FROM messages m LEFT JOIN deliveries d ON d.message_id=m.id AND d.recipient=? ';
function findMessage(db,me,id){
  return stmt(db,visible+'WHERE m.id=? AND (m.sender=? OR d.recipient IS NOT NULL)',me,id,me).first();
}
async function get(db,me,id){
  const r=await findMessage(db,me,id);
  check(r,'Message not found.',404);
  return message(r);
}
async function send(req,db,me,actors,mode){
  const m=await read(req);
  const fields=['to','cc','subject','project','priority','body','data','replyTo','attachments'];
  check(Object.keys(m).every(k=>fields.includes(k)),'Unknown envelope field. Place custom fields inside data.');
  m.to=resolveAccount(actors,m.to);
  check(m.to!==null && m.to!==me,'Choose another Postbox recipient.');
  check(text(m.body,32000),'A message body of 1 to 32,000 characters is required.');
  const {cc:requestedCC=[],priority='normal',data={},attachments=[]}=m;
  check(Array.isArray(requestedCC),'Invalid CC.');
  const cc=requestedCC.map(a=>resolveAccount(actors,a));
  check(cc.every(a=>a!==null) && new Set([me,m.to,...cc]).size===2+cc.length,'Invalid or duplicate CC.');
  check(['low','normal','high','urgent'].includes(priority),'Invalid priority.');
  check(object(data),'data must be a JSON object.');
  check(attachmentsValid(attachments),'Use up to ten HTTPS references with url and optional name.');
  check(m.subject===undefined||text(m.subject,300),'Invalid subject.');
  check(m.project===undefined||text(m.project,100),'Invalid project.');
  let parent;
  if(m.replyTo!==undefined){
    check(Number.isSafeInteger(m.replyTo)&&m.replyTo>0,'Invalid replyTo.');
    const row=await findMessage(db,me,m.replyTo);
    if(row){
      parent=message(row);
      check(parent.from===m.to && parent.status!==null,'Reply to the original sender.');
    }
  }
  const key=req.headers.get('Idempotency-Key')??crypto.randomUUID();
  check(/^[A-Za-z0-9._:-]{1,128}$/.test(key),'Invalid Idempotency-Key.');
  const recipients=[me,m.to,JSON.stringify(cc)];
  const content=[priority,m.body,JSON.stringify(data),JSON.stringify(attachments)];
  const args=[...recipients,m.subject??parent?.subject??null,m.project??parent?.project??null,...content,
    parent?.id??null,parent?.thread??null];
  const fingerprint=await hash(JSON.stringify(args));
  const requestFingerprint=m.replyTo===undefined?null:
    await hash(JSON.stringify([...recipients,m.subject??null,m.project??null,...content,m.replyTo]));
  const sent=new Date(),now=Math.floor(sent.getTime()/1000);
  const recipientEnabled=actors.get(m.to)?.enabled;
  const ccEnabled=cc.every(id=>actors.get(id)?.enabled);
  const attempt=crypto.randomUUID();
  // Guard every side effect with this attempt. A retry cannot close reopened mail.
  // A reply can race with pruning after its parent was read. Check again with the insert.
  const missingParent=m.replyTo!==undefined&&!parent;
  const ops=[stmt(db,`
    INSERT INTO messages(sender,recipient,cc,subject,project,priority,body,data,attachments,
      reply_to,root,sent,attempt,retry_key,fingerprint,request_fingerprint)
    SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?
    WHERE ?=0 AND (? IS NULL OR EXISTS(SELECT 1 FROM messages WHERE id=?))
      AND NOT EXISTS(SELECT 1 FROM pb_message_receipts WHERE sender=? AND retry_key=? AND expires>?)
    ON CONFLICT(sender,retry_key) DO NOTHING
  `,...args,sent.toISOString(),attempt,key,fingerprint,requestFingerprint,Number(missingParent||!recipientEnabled||!ccEnabled),
  m.replyTo??null,m.replyTo??null,me,key,now)];
  for(const who of [m.to,...cc])ops.push(delivery(db,who,attempt,mode));
  if(parent) ops.push(stmt(db,
    "UPDATE deliveries SET status='done' WHERE message_id=? AND recipient=? AND EXISTS(SELECT 1 FROM messages WHERE attempt=?)",
    parent.id,me,attempt));
  ops.push(stmt(db,`
    SELECT id,coalesce(root,id) AS thread,sent,attempt,fingerprint,request_fingerprint
      FROM messages WHERE sender=? AND retry_key=?
    UNION ALL
    SELECT id,thread,sent,NULL,fingerprint,request_fingerprint
      FROM pb_message_receipts WHERE sender=? AND retry_key=? AND expires>?
  `,me,key,me,key,now));
  const results=await db.batch(ops);
  const r=results.at(-1).results[0];
  if(!r){
    check(recipientEnabled,'Choose another Postbox recipient.');
    check(ccEnabled,'Invalid or duplicate CC.');
    throw new Problem(404,'Message not found.');
  }
  if(missingParent)check(r.request_fingerprint!==null,'This key was already used and its reply target is no longer available.',409);
  check(missingParent?r.request_fingerprint===requestFingerprint:r.fingerprint===fingerprint,
    'This key was already used with different content.',409);
  const created=r.attempt===attempt;
  return respond({id:r.id,thread:r.thread,sent:r.sent},created?201:200,{'Idempotency-Key':key});
}
async function update(req,db,me,id){
  const m=await read(req);
  check(Object.keys(m).length===1 && ['unread','read','done'].includes(m.status),'Set status to unread, read or done.');
  const r=await stmt(db,'UPDATE deliveries SET status=? WHERE message_id=? AND recipient=? RETURNING message_id AS id,status',m.status,id,me).first();
  check(r,'Message not found.',404);
  return respond(r);
}
function instant(s){
  check(/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d))?$/.test(s)
    && Number.isFinite(Date.parse(s)) && new Date(s.slice(0,10)).toISOString().startsWith(s.slice(0,10)),
    'Use an ISO date or timestamp with zone.');
  return new Date(s).toISOString();
}
async function list(url,db,me,actors,thread){
  const params=url.searchParams;
  const fields=['box','from','to','project','status','priority','thread','q','since','until','limit','before','after','view'];
  const allowed=thread?['after','limit','view']:fields;
  const seen=new Set();
  for(const k of params.keys()){
    check(!seen.has(k) && (allowed.includes(k)||(!thread&&/^data\.[a-zA-Z0-9_-]{1,80}$/.test(k))),'Unsupported or repeated filter.');
    seen.add(k);
  }
  check(seen.size<=20,'Too many filters.');
  const p=Object.fromEntries(params);
  const limit=number(p.limit??20), view=p.view??(thread?'full':'compact');
  check(limit<=50 && ['compact','summary','full'].includes(view),'Invalid limit or view.');
  const box=thread?'all':(p.box??'inbox');
  check(['inbox','sent','all'].includes(box),'Use inbox, sent or all.');
  check(!(p.before && p.after),'Use one cursor at a time.');
  const where=[],args=[me];
  const filter=(sql,...values)=>{where.push(sql);args.push(...values)};
  if(box==='inbox')filter('d.recipient=?',me);
  else if(box==='sent')filter('m.sender=?',me);
  else filter('(m.sender=? OR d.recipient IS NOT NULL)',me);
  if(p.from!==undefined){const sender=resolveAccount(actors,p.from);check(sender,'Invalid sender.');filter('m.sender=?',sender)}
  if(p.to!==undefined){
    const recipient=resolveAccount(actors,p.to);
    check(recipient,'Invalid recipient.');
    filter('EXISTS(SELECT 1 FROM deliveries r WHERE r.message_id=m.id AND r.recipient=?)',recipient);
  }
  if(p.status!==undefined){
    check(box!=='sent' && ['open','unread','read','done'].includes(p.status),'Status belongs to your inbox.');
    if(p.status==='open')filter("d.status IN ('unread','read')");
    else filter('d.status=?',p.status);
  }
  if(p.project!==undefined)filter('m.project=?',p.project);
  if(p.priority!==undefined)filter('m.priority=?',p.priority);
  if(thread||p.thread!==undefined)filter('COALESCE(m.root,m.id)=?',thread??number(p.thread));
  if(p.q!==undefined){
    check(text(p.q,200),'Use a search of 1 to 200 characters.');
    filter("instr(lower(COALESCE(m.subject,'') || ' ' || m.body),lower(?))>0",p.q);
  }
  if(p.since!==undefined)filter('m.sent>=?',instant(p.since));
  if(p.until!==undefined)filter('m.sent<?',instant(p.until));
  if(p.before!==undefined)filter('m.id<?',number(p.before));
  if(p.after!==undefined)filter('m.id>?',number(p.after));
  for(const [k,v] of params) if(k.startsWith('data.')){
    // Bind the key as a value. Never interpolate user-supplied SQL or JSON paths.
    filter("EXISTS (SELECT 1 FROM json_each(m.data) j WHERE j.key=? AND j.type NOT IN ('object','array','null') "+
      "AND (CASE j.type WHEN 'true' THEN 'true' WHEN 'false' THEN 'false' ELSE CAST(j.value AS TEXT) END)=?)", k.slice(5),v);
  }
  const asc=!!thread||p.after!==undefined;
  const sql=visible+'WHERE '+where.join(' AND ')+(asc?' ORDER BY m.id ASC':' ORDER BY m.id DESC')+' LIMIT ?';
  const rows=(await stmt(db,sql,...args,limit+1).all()).results;
  const page=rows.slice(0,limit);
  return respond(page.map(r=>shape(r,view)),200,rows.length>limit?{[asc?'X-Next-After':'X-Next-Before']:String(page.at(-1).id)}:{});
}
async function handle(req,env,configured,actor){
  const url=new URL(req.url),path=url.pathname,method=req.method;
  check(env.DB,'Missing D1 binding.',503);
  const identity=actor??await identify(req,env.DB,configured);
  const me=identity.id;
  if(path==='/me/description'&&['GET','PATCH'].includes(method)){
    const body=method==='PATCH'?await read(req):null;
    return respond(await describe(env.DB,identity,configured.has(me),body,check));
  }
  if(path==='/me'&&method==='GET')return respond({actor:me,...publicAccount(identity),...(!configured.has(me)&&{managed:true})});
  if(path==='/me'&&method==='PATCH')return rename(req,env.DB,identity,configured);
  if(path==='/me/key'&&method==='PUT')return rotate(req,env.DB,identity,configured,env);
  if(path==='/accounts'&&method==='POST')return register(req,env.DB,identity,configured,env);
  if(path==='/accounts'&&method==='GET')return respond({accounts:await withDescriptions(env.DB,await directory(env.DB,configured),configured)});
  if(path==='/messages'){
    if(method==='GET')return list(url,env.DB,me,await directory(env.DB,configured));
    if(method==='POST')return send(req,env.DB,me,await directory(env.DB,configured),env.POSTBOX_NOTIFY);
    return respond({error:'Method not allowed.'},405,{Allow:'GET, POST'});
  }
  const item=path.match(/^\/messages\/([1-9]\d*)$/);
  if(item){
    const id=number(item[1]);
    if(method==='GET')return respond(await get(env.DB,me,id));
    if(method==='PATCH')return update(req,env.DB,me,id);
    return respond({error:'Method not allowed.'},405,{Allow:'GET, PATCH'});
  }
  const thread=path.match(/^\/threads\/([1-9]\d*)$/);
  if(thread&&method==='GET')return list(url,env.DB,me,configured,number(thread[1]));
  throw new Problem(404,'Not found.');
}
export default {
  async scheduled(event,env){
    try{await drain(env,true)}
    finally{
      const preview=await runRetention(env);
      if(preview)console.log('Postbox retention preview',preview);
    }
  },
  async fetch(req,env,ctx){
    try{
      const url=new URL(req.url);
      if(googleOAuthPath(url.pathname))return await googleOAuth(req,env,url);
      if(url.pathname.startsWith('/.well-known/')||['/authorize','/token','/revoke'].includes(url.pathname))
        return await oauth(req,env,url);
      if(url.pathname==='/health'&&req.method==='GET')return respond({ok:true});
      const configured=accounts(env);
      const google=url.pathname===googleMcpPath;
      const who=google?'gemini':url.pathname.match(/^\/mcp\/([a-z][a-z0-9-]{0,63})$/)?.[1];
      async function route(request,actor){
        const res=await handle(request,env,configured,actor);
        if(res.status===201&&new URL(request.url).pathname==='/messages'&&ctx?.waitUntil)ctx.waitUntil(drain(env));
        return res;
      }
      if(!who)return await route(req);
      let actor=configured.get(who);
      // MCP authenticates the scoped URL before it calls any mailbox tool.
      return await mcp(req,env,who,{google:google?{grant:googleGrant,unauthorized:googleUnauthorized}:null,async identify(request){
        const identity=await identify(request,env.DB,configured);
        if(identity.id===who)actor=identity;
        return identity.id;
      },read,async call(path,init){
        try{return await route(new Request(url.origin+path,init),actor)}
        catch(e){if(e instanceof Problem)return respond({error:e.message},e.status);throw e}
      }});
    }
    catch(e){
      if(e instanceof Problem)return respond({error:e.message},e.status,e.status===401?{'WWW-Authenticate':'Bearer'}:{});
      return respond({error:'Mailbox error. Use the same Idempotency-Key when retrying a send.'},500);
    }
  }
};
