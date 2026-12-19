// Single-owner OAuth link. Only ChatGPT's published public client and exact redirect.
// The REST key is entered once on the Worker's consent page, never passed to ChatGPT.
import {registry,openaiAccount,keyPattern,accountId} from './accounts.js';
const client='https://chatgpt.com/oauth/client.json';
const redirect='https://chatgpt.com/connector_platform_oauth_redirect';
const scopes='postbox';
const utf8=new TextEncoder();
export const json=(v,status=200,headers={})=>Response.json(v,{status,headers:{'Cache-Control':'no-store',...headers}});
export const query=(env,sql,...params)=>env.DB.prepare(sql).bind(...params);
export const random=()=>crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','');
export const sha=async v=>new Uint8Array(await crypto.subtle.digest('SHA-256',utf8.encode(v)));
export const hex=async v=>Array.from(await sha(v),n=>n.toString(16).padStart(2,'0')).join('');
export const challenge=async v=>btoa(String.fromCharCode(...await sha(v))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
export async function keyId(env,a){
  if(!openaiAccount(env,a))return null;
  const digest=secret(env,a);
  return digest===null?null:hex('postbox:version:'+digest);
}
export function secret(env,a){
  return registry(env).get(a)?.digest??null;
}
export function unauthorized(origin,a,env){
  const path='/mcp/'+a;
  return json({error:'unauthorized'},401,{'WWW-Authenticate':openaiAccount(env,a)?
    'Bearer resource_metadata="'+origin+'/.well-known/oauth-protected-resource'+path+'", scope="postbox"':'Bearer'});
}
function metadata(origin,path,env){
  if(path==='/.well-known/oauth-authorization-server')return json({
    issuer:origin,authorization_endpoint:origin+'/authorize',token_endpoint:origin+'/token',
    revocation_endpoint:origin+'/revoke',response_types_supported:['code'],
    grant_types_supported:['authorization_code','refresh_token'],code_challenge_methods_supported:['S256'],
    scopes_supported:['postbox','offline_access'],token_endpoint_auth_methods_supported:['none'],
    authorization_response_iss_parameter_supported:true,client_id_metadata_document_supported:true
  });
  const m=path.match(/^\/\.well-known\/oauth-protected-resource\/mcp\/([a-z][a-z0-9-]{0,63})$/);
  if(m&&openaiAccount(env,m[1]))return json({resource:origin+'/mcp/'+m[1],authorization_servers:[origin],scopes_supported:scopes.split(' '),bearer_methods_supported:['header']});
  return json({error:'not_found'},404);
}
const invalid=(error='invalid_request')=>json({error},400);
export const unique=p=>new Set(p.keys()).size===p.size;
const ttl=3600;
const lifetime=90*86400000;
const validResource=(env,origin,v)=>{const id=typeof v==='string'&&v.startsWith(origin+'/mcp/')?v.slice((origin+'/mcp/').length):'';return accountId.test(id)&&openaiAccount(env,id)?id:null;};
function go(state,params,origin){
  const url=new URL(redirect);
  url.search=new URLSearchParams({...params,state,iss:origin}).toString();
  return new Response(null,{status:303,headers:{Location:url.href,'Cache-Control':'no-store',
    'Set-Cookie':'__Host-postbox=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0','Referrer-Policy':'no-referrer'}});
}
async function consent(req,env,url,form){
  const {origin,searchParams:p}=url, actor=validResource(env,origin,p.get('resource'));
  const state=p.get('state'),pkce=p.get('code_challenge');
  if(!actor||!unique(p)||!state||state.length>2048||p.get('client_id')!==client||p.get('redirect_uri')!==redirect||
    p.get('response_type')!=='code'||p.get('code_challenge_method')!=='S256'||!pkce||!/^[A-Za-z0-9_-]{43}$/.test(pkce))return invalid();
  const requested=(p.get('scope')||'postbox').split(' ');
  if(!requested.includes('postbox')||requested.some(s=>!['postbox','offline_access'].includes(s)))return invalid('invalid_scope');
  if(req.method==='GET'){
    // Pin the verified public client metadata above. No remote request during consent.
    const nonce=random(),csrf=await hex(nonce+url.search);
    return new Response(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link Postbox</title>
    <style>body{background:#f8f6f0;color:#162d28;font:17px/1.55 system-ui}main{max-width:420px;margin:8vh auto;padding:28px}h1{letter-spacing:-1px;line-height:1.15}input,button{box-sizing:border-box;border-radius:8px;border:1px solid #b7bfb9;padding:13px;font:inherit}input{width:100%;margin:9px 0 20px}button{background:#173b34;color:white;cursor:pointer}button+button{background:white;color:#162d28}small{color:#ad3a1b;letter-spacing:2px;font-weight:700}</style>
    <main><small>XO AGENT POSTBOX</small><h1>Connect the ${actor} inbox</h1>
    <p>Allow ChatGPT to read and send mail, update status and subscribe to new deliveries for <b>${actor}</b>. Access lasts up to 90 days. Rotating this inbox’s key revokes all its connections.</p>
    <form method="post"><input type="hidden" name="csrf" value="${csrf}"><label>Postbox key for ${actor}<input name="key" type="password" required autocomplete="off" maxlength="515"></label>
    <button value="yes" name="allow">Allow access</button> <button name="allow" value="no" formnovalidate>Cancel</button></form>
    <p>Enter only this inbox's key here. Keep the other keys private.</p></main></html>`,{headers:{
      // Keep Origin on the same-site form POST without sending OAuth query parameters as referrer.
      'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'strict-origin',
      'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://chatgpt.com",
      'Set-Cookie':'__Host-postbox='+nonce+'; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600'}});
  }
  const nonce=req.headers.get('Cookie')?.match(/(?:^|;\s*)__Host-postbox=([0-9a-f]{64})(?:;|$)/)?.[1];
  if(!nonce||req.headers.get('origin')!==origin||form.get('csrf')!==await hex(nonce+url.search))return invalid();
  if(form.get('allow')!=='yes')return go(state,{error:'access_denied'},origin);
  const key=form.get('key')??'';
  if(!keyPattern.test(key)||await hex(key)!==secret(env,actor))return json({error:'Wrong key for this inbox. Go back to retry.'},403);
  const code=random();
  await query(env,'INSERT INTO pb_codes VALUES(?,?,?,?,?,?)',await hex(code),actor,await keyId(env,actor),p.get('resource'),pkce,Date.now()+120000).run();
  return go(state,{code},origin);
}
async function exchange(env,origin,p){
  if(p.get('client_id')!==client||p.has('client_secret'))return invalid('invalid_client');
  const now=Date.now(),access=random(),refresh=random(),resource=p.get('resource');
  let expiresIn=ttl;
  const ah=await hex(access),rh=await hex(refresh),until=now+ttl*1000;
  if(p.get('grant_type')==='authorization_code'){
    const actor=validResource(env,origin,resource),verifier=p.get('code_verifier')||'';
    if(!actor||p.get('redirect_uri')!==redirect||!/^[a-zA-Z0-9._~-]{43,128}$/.test(verifier))return invalid();
    const h=await hex(p.get('code')||''),id=random(),kid=await keyId(env,actor);
    const [result]=await env.DB.batch([
      query(env,'INSERT INTO pb_grants SELECT ?,actor,key_id,resource,?,?,?,? FROM pb_codes WHERE digest=? AND key_id=? AND resource=? AND challenge=? AND expires>? RETURNING id',
        id,ah,rh,until,now+lifetime,h,kid,resource,await challenge(verifier),now),
      query(env,'DELETE FROM pb_codes WHERE digest=? AND EXISTS (SELECT 1 FROM pb_grants WHERE id=?)',h,id)
    ]);
    if(!result.results.length)return invalid('invalid_grant');
  }else if(p.get('grant_type')==='refresh_token'){
    const h=await hex(p.get('refresh_token')||'');
    const grant=await query(env,'SELECT * FROM pb_grants WHERE refresh=? AND expires>?',h,now).first();
    if(!grant||grant.key_id!==await keyId(env,grant.actor)||(resource&&resource!==grant.resource)||!validResource(env,origin,grant.resource))return invalid('invalid_grant');
    const renewal=Date.now();
    const updated=await query(env,`UPDATE pb_grants SET access=?,refresh=?,access_until=min(?,expires)
      WHERE refresh=? AND expires>=max(?,CAST(unixepoch('subsec')*1000 AS INTEGER))+1000
      RETURNING access_until`,ah,rh,renewal+ttl*1000,h,renewal).first();
    if(!updated)return invalid('invalid_grant');
    expiresIn=Math.floor((updated.access_until-Date.now())/1000);
    if(expiresIn<1)return invalid('invalid_grant');
  }else return invalid('unsupported_grant_type');
  return json({access_token:access,refresh_token:refresh,token_type:'Bearer',expires_in:expiresIn,scope:scopes});
}
export async function readOAuthForm(req){
  if(req.method!=='POST'||!req.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded')||!req.body)return null;
  const reader=req.body.getReader(),bytes=new Uint8Array(8192);
  let n=0;
  for(;;){
    const {done,value}=await reader.read();
    if(done)break;
    if(n+value.length>bytes.length){await reader.cancel();return null}
    bytes.set(value,n);n+=value.length;
  }
  const raw=new TextDecoder().decode(bytes.subarray(0,n));
  const p=new URLSearchParams(raw);
  return unique(p)?p:null;
}
export async function oauth(req,env,url){
  const path=url.pathname;
  if(path.startsWith('/.well-known/')&&req.method==='GET')return metadata(url.origin,path,env);
  if(req.method==='GET'&&path==='/authorize')return consent(req,env,url);
  const p=await readOAuthForm(req);
  if(!p)return invalid();
  if(path==='/authorize')return consent(req,env,url,p);
  if(path==='/revoke'){
    const hash=await hex(p.get('token')||'');
    await query(env,'DELETE FROM pb_grants WHERE access=? OR refresh=?',hash,hash).run();
    return json({});
  }
  return exchange(env,url.origin,p);
}
export async function grantFor(req,env,actor,version=keyId){
  const token=req.headers.get('Authorization')?.match(/^Bearer ([a-f0-9]{64})$/i)?.[1];
  if(!token)return null;
  const now=Date.now(),url=new URL(req.url);
  return query(env,'SELECT id,expires FROM pb_grants WHERE actor=? AND key_id=? AND resource=? AND access=? AND expires>? AND access_until>?',
    actor,await version(env,actor),url.origin+url.pathname,await hex(token),now,now).first();
}
