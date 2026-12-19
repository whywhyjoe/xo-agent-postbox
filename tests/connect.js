import assert from 'node:assert/strict';
import {randomBytes,createHash,createHmac} from 'node:crypto';
import worker from '../src/worker.js';
import {generate} from '../scripts/keys.js';

export async function checkConnectors(DB){
  const {keys,secrets}=generate(),env={DB,...secrets},origin='https://postbox.invalid';
  const client_id='https://chatgpt.com/oauth/client.json',redirect_uri='https://chatgpt.com/connector_platform_oauth_redirect';
  const callback='https://connectors.api.openai.com/synthetic-test';
  const original=globalThis.fetch,received=[],pending=[];
  let wrong=true,status=503,checks=0,signatures=[];
  const secret=()=> 'whsec_'+randomBytes(32).toString('base64');
  const sub={name:'message.created',arguments:{},cursor:null,delivery:{mode:'webhook',url:callback,secret:secret()}};
  const request=(path,init)=>worker.fetch(new Request(origin+path,init),env,{waitUntil:p=>pending.push(p)});
  const flush=async()=>{await Promise.all(pending.splice(0))};
  const form=(path,params,headers={})=>request(path,{method:'POST',headers,body:new URLSearchParams(params)});
  const rpc=(who,token,method,params={})=>request('/mcp/'+who,{method:'POST',headers:{
    Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',method,id:1,params})});
  async function result(...args){
    const r=await rpc(...args),v=await r.json();
    assert.equal(r.status,200,JSON.stringify(v));assert.ok(v.result,JSON.stringify(v));
    return v.result;
  }
  async function tool(actor,token,name,args,error=false){
    const r=await result(actor,token,'tools/call',{name,arguments:args});
    assert.equal(r.isError,error,r.content[0].text);
    await flush();
    return JSON.parse(r.content[0].text);
  }
  async function login(actor){
    const resource=origin+'/mcp/'+actor,code_verifier=randomBytes(48).toString('base64url');
    const params={resource,client_id,redirect_uri,code_challenge:createHash('sha256').update(code_verifier).digest('base64url'),
      code_challenge_method:'S256',state:'test',response_type:'code',scope:'postbox'};
    const path='/authorize?'+new URLSearchParams(params);
    assert.equal((await request(path.replace('chatgpt.com%2Fconnector','bad.invalid%2Fconnector'))).status,400);
    const page=await request(path),cookie=page.headers.get('Set-Cookie').split(';')[0];
    const csrf=(await page.text()).match(/name="csrf" value="([a-f0-9]+)"/)[1];
    // HTML form navigation with no-referrer sends Origin: null, even on same-origin POST.
    const policy=page.headers.get('Referrer-Policy');
    const navigationOrigin=policy==='no-referrer'?'null':origin;
    const fields={csrf,allow:'yes',key:keys[actor]};
    assert.equal((await form(path,fields,{origin})).status,400);
    for(const other of ['null','https://example.invalid','']){
      assert.equal((await form(path,fields,{origin:other,cookie})).status,400);
    }
    assert.equal((await form(path,{...fields,csrf:'invalid'},{origin,cookie})).status,400);
    assert.equal((await form(path,{...fields,key:keys.duet},{origin:navigationOrigin,cookie})).status,403);
    assert.equal(policy,'strict-origin');
    const r=await form(path,fields,{origin,cookie});
    assert.equal(r.status,303);
    assert.equal(r.headers.get('Referrer-Policy'),'no-referrer');
    const to=new URL(r.headers.get('Location'));
    assert.equal(to.origin+to.pathname,redirect_uri);
    const ticket={client_id,resource,redirect_uri,code_verifier,code:to.searchParams.get('code'),grant_type:'authorization_code'};
    assert.equal((await form('/token',{...ticket,code_verifier:'x'.repeat(45)})).status,400);
    const token=await form('/token',ticket);
    assert.equal(token.status,200);
    assert.equal((await form('/token',ticket)).status,400);
    return token.json();
  }
  globalThis.fetch=async(url,init)=>{
    assert.equal(url,callback);assert.equal(init.redirect,'manual');
    const h=init.headers,data=JSON.parse(init.body);
    assert.ok(h['X-MCP-Subscription-Id'].startsWith('sub_'));
    signatures=h['webhook-signature'].split(' ');
    const expected=createHmac('sha256',Buffer.from(sub.delivery.secret.slice(6),'base64'))
      .update(h['webhook-id']+'.'+h['webhook-timestamp']+'.'+init.body).digest('base64');
    assert.equal(signatures[0],'v1,'+expected);
    if(data.type==='verification'){
      checks++;
      return Response.json({challenge:wrong?'wrong':data.challenge});
    }
    assert.equal(data.eventId,h['webhook-id']);
    received.push(data);
    return new Response(null,{status});
  };
  try{
    const challenge=await rpc('chatgpt',keys.chatgpt,'initialize');
    assert.equal(challenge.status,401);assert.match(challenge.headers.get('WWW-Authenticate'),/resource_metadata/);
    assert.equal((await (await request('/.well-known/oauth-protected-resource/mcp/blaze')).json()).resource,origin+'/mcp/blaze');
    const chat=await login('chatgpt'),blaze=await login('blaze');
    assert.equal((await rpc('blaze',chat.access_token,'ping')).status,401);
    assert.equal((await rpc('claude',keys.duet,'ping')).status,401);
    assert.equal((await result('duet',keys.duet,'initialize')).capabilities.events,undefined);
    const open=(method,params)=>result('chatgpt',chat.access_token,method,params);
    const discover=await open('server/discover');
    assert.deepEqual(discover.capabilities.events,{});
    assert.equal(discover.resultType,'complete');
    assert.equal(discover.cacheScope,'private');
    assert.equal(discover.ttlMs,0);
    assert.equal(discover._meta['io.modelcontextprotocol/serverInfo'].name,'postbox-chatgpt');
    assert.deepEqual(discover.serverInfo,discover._meta['io.modelcontextprotocol/serverInfo']);
    const meta={_meta:{'io.modelcontextprotocol/protocolVersion':'2026-07-28'}};
    const modern=await open('tools/list',meta);
    assert.equal(modern.ttlMs,0);assert.equal(modern.cacheScope,'private');
    assert.equal(modern.resultType,'complete');
    assert.equal((await open('tools/list')).resultType,undefined);
    assert.equal((await open('tools/call',{...meta,name:'inbox',arguments:{limit:1}})).resultType,'complete');
    assert.equal((await open('tools/list')).tools.length,4);
    assert.equal((await open('events/list')).events[0].name,sub.name);
    const bad=async p=>(await (await rpc('chatgpt',chat.access_token,'events/subscribe',p)).json()).error.code;
    assert.equal(await bad({...sub,delivery:{...sub.delivery,url:'https://localhost/test'}}),-32602);
    for(const url of ['https://api.openai.com/cb','https://connectors.api.openai.com.example.invalid/cb',
      'https://connectors.api.openai.com:9443/cb','https://user@connectors.api.openai.com/cb',
      'http://connectors.api.openai.com/cb']){
      assert.equal(await bad({...sub,delivery:{...sub.delivery,url}}),-32602);
    }
    assert.equal(checks,0);
    assert.equal(await bad(sub),-32015);
    wrong=false;
    const active=await open('events/subscribe',sub);
    assert.equal((await open('events/subscribe',sub)).id,active.id);
    assert.equal(checks,2);
    await worker.scheduled({},env);
    assert.equal(received.length,0);
    const message={key:'mcp-test',to:'chatgpt',body:'test content',data:{extra:{nested:true}}};
    const mail=await tool('claude',keys.claude,'send',message);
    assert.equal(received.length,1);
    assert.deepEqual(received[0].data,{message_id:mail.id,recipient:'chatgpt'});
    assert.ok(!JSON.stringify(received).includes('test content'));
    assert.deepEqual(await tool('claude',keys.claude,'send',message),mail);
    assert.equal(received.length,1);
    await tool('blaze',blaze.access_token,'inbox',{id:mail.id},true);
    assert.deepEqual((await tool('chatgpt',chat.access_token,'inbox',{id:mail.id})).data,message.data);
    const refresh={client_id,grant_type:'refresh_token',refresh_token:chat.refresh_token};
    const fresh=await (await form('/token',refresh)).json();
    assert.equal((await form('/token',refresh)).status,400);
    assert.equal((await rpc('chatgpt',chat.access_token,'ping')).status,401);
    Object.assign(chat,fresh);
    sub.delivery.secret=secret();
    assert.equal((await open('events/subscribe',sub)).id,active.id);
    status=204;
    await DB.prepare('UPDATE pb_subscriptions SET due=0').run();
    await worker.scheduled({},env);
    assert.equal(signatures.length,2);
    assert.deepEqual(received[1],received[0]);
    await tool('chatgpt',chat.access_token,'set_status',{id:mail.id,status:'read'});
    const reply=await tool('chatgpt',chat.access_token,'send',{key:'reply',to:'claude',body:'OK',replyTo:mail.id});
    assert.equal(reply.thread,mail.id);
    assert.equal((await tool('claude',keys.claude,'inbox',{id:reply.id,view:'full'})).body,'OK');
    assert.equal((await tool('chatgpt',chat.access_token,'inbox',{id:mail.id})).status,'done');
    const stop={...sub,delivery:{mode:'webhook',url:callback}};
    await open('events/unsubscribe',stop);await open('events/unsubscribe',stop);
    await tool('claude',keys.claude,'send',{...message,key:'after-stop'});
    assert.equal(received.length,2);
    await open('events/subscribe',sub);
    await DB.prepare('UPDATE pb_subscriptions SET expires=0').run();
    await worker.scheduled({},env);
    assert.equal((await DB.prepare('SELECT count(*) AS n FROM pb_subscriptions').first()).n,0);
    await open('events/subscribe',sub);
    status=410;
    await tool('claude',keys.claude,'send',{...message,key:'gone'});
    assert.equal(received.length,3);
    assert.equal((await DB.prepare('SELECT count(*) AS n FROM pb_subscriptions').first()).n,0);
    await open('events/subscribe',sub);
    await form('/revoke',{token:chat.refresh_token});
    assert.equal((await rpc('chatgpt',chat.access_token,'ping')).status,401);
    await tool('claude',keys.claude,'send',{...message,key:'after-revoke'});
    assert.equal(received.length,3);
    assert.equal((await DB.prepare('SELECT count(*) AS n FROM pb_subscriptions').first()).n,0);
    // Re-enrollment, key rotation, disabled actors, expiry and lease isolation.
    status=204;
    const originalGrant=await login('chatgpt');
    Object.assign(chat,originalGrant);
    await open('events/subscribe',sub);
    const competitor=await login('chatgpt');
    assert.equal((await (await rpc('chatgpt',competitor.access_token,'events/subscribe',sub)).json()).error.code,-32602);
    const inspect=()=>DB.prepare("SELECT * FROM pb_subscriptions WHERE actor='chatgpt'").first();
    const hold=async()=>DB.prepare("UPDATE pb_subscriptions SET lease='old',lease_until=9800000000000,tries=5,due=9800000000000 WHERE actor='chatgpt'").run();
    await hold();
    await open('events/subscribe',sub);
    assert.equal((await inspect()).lease,'old');
    assert.equal((await inspect()).tries,5);
    await DB.prepare('UPDATE pb_subscriptions SET expires=1').run();
    await open('events/subscribe',sub);
    const clean=await inspect();
    assert.deepEqual([clean.lease,clean.lease_until,clean.tries,clean.due],[null,0,0,0]);
    await DB.prepare("DELETE FROM pb_subscriptions WHERE lease='old'").run();
    assert.ok(await inspect());
    await hold();
    const rotated=generate(),conf=JSON.parse(env.POSTBOX_KEYS);
    conf.chatgpt=JSON.parse(rotated.secrets.POSTBOX_KEYS).chatgpt;
    keys.chatgpt=rotated.keys.chatgpt;
    env.POSTBOX_KEYS=JSON.stringify(conf);
    assert.equal((await rpc('chatgpt',chat.access_token,'ping')).status,401);
    Object.assign(chat,await login('chatgpt'));
    await open('events/subscribe',sub);
    const changed=await inspect();
    assert.notEqual(changed.grant_id,clean.grant_id);
    assert.equal(changed.lease,null);
    const stage=async (n,expected=201)=>{
      const res=await worker.fetch(new Request(origin+'/messages',{method:'POST',headers:{
        Authorization:'Bearer '+keys.claude,'Content-Type':'application/json'},body:JSON.stringify({to:'chatgpt',body:'burst '+n})}),env);
      assert.equal(res.status,expected);
    };
    // Expire a leased subscription during verification. No replay, stale lease
    // or previous signing key may carry over into the replacement.
    const normalFetch=globalThis.fetch;
    const clock=Date.now;
    const start=clock();
    let tick=start;
    try{
      Date.now=()=>tick;
      await hold();
      await DB.prepare("UPDATE pb_subscriptions SET expires=? WHERE actor='chatgpt'").bind(start+2000).run();
      sub.delivery.secret=secret();
      globalThis.fetch=async(...args)=>{
        tick=start+3000;
        await stage('during verification');
        await worker.scheduled({},env);
        return normalFetch(...args);
      };
      await open('events/subscribe',sub);
      const replacement=await inspect();
      assert.deepEqual([replacement.lease,replacement.lease_until,replacement.tries,replacement.due],[null,0,0,0]);
      assert.equal(replacement.cursor,(await DB.prepare("SELECT max(seq) AS n FROM deliveries WHERE recipient='chatgpt'").first()).n);
    }finally{Date.now=clock;globalThis.fetch=normalFetch}
    // Renew while the first delivery is in flight. The next one must use
    // the new secret. normalFetch checks the first signature against it.
    const before=received.length;
    await stage('before rotation');
    let rotate=true;
    globalThis.fetch=async(...args)=>{
      const response=await normalFetch(...args);
      if(rotate){
        rotate=false;
        assert.equal(signatures.length,1);
        sub.delivery.secret=secret();
        await open('events/subscribe',sub);
        await stage('after rotation');
      }
      return response;
    };
    try{await worker.scheduled({},env)}finally{globalThis.fetch=normalFetch}
    assert.equal(received.length-before,2);
    assert.equal(signatures.length,2);
    // Force a competing write while the outer request verifies its callback.
    const race=async action=>{
      const incoming={...sub,delivery:{...sub.delivery,secret:secret()}};
      globalThis.fetch=async(...args)=>{
        globalThis.fetch=normalFetch;
        const response=Response.json({challenge:JSON.parse(args[1].body).challenge});
        await action(incoming);
        return response;
      };
      try{return (await (await rpc('chatgpt',chat.access_token,'events/subscribe',incoming)).json()).error}
      finally{globalThis.fetch=normalFetch}
    };
    const cancelled=await race(()=>open('events/unsubscribe',stop));
    assert.equal(cancelled.code,-32602);
    assert.equal(await inspect(),null);
    for(const mode of ['insert','renew']){
      const error=await race(async incoming=>{
        sub.delivery.secret=incoming.delivery.secret;
        await open('events/subscribe',incoming);
      });
      assert.equal(error.code,-32000,mode);
      assert.equal(error.data.retryable,true);
      assert.equal((await open('events/subscribe',sub)).id,active.id);
    }
    const count=received.length;
    await stage(0);
    let once=true;
    globalThis.fetch=async(...args)=>{
      if(once){once=false;for(let n=1;n<6;n++)await stage(n)}
      return normalFetch(...args);
    };
    await worker.scheduled({},env);
    globalThis.fetch=normalFetch;
    assert.equal(received.length-count,6);
    assert.equal(new Set(received.slice(count).map(d=>d.eventId)).size,6);
    // A broken sibling must not end the scheduled event before its peer checkpoints.
    await result('blaze',blaze.access_token,'events/subscribe',sub);
    await DB.prepare("UPDATE pb_subscriptions SET sealed='invalid' WHERE actor='blaze'").run();
    const staged=await worker.fetch(new Request(origin+'/messages',{method:'POST',headers:{
      Authorization:'Bearer '+keys.claude,'Content-Type':'application/json'},
      body:JSON.stringify({to:'blaze',cc:['chatgpt'],body:'two recipients'})}),env);
    const both=await staged.json();
    assert.equal(staged.status,201);
    await assert.rejects(worker.scheduled({},env),error=>{
      assert.ok(error instanceof AggregateError);
      assert.match(error.message,/delivery incomplete/);
      assert.equal(error.errors.length,1);
      assert.ok(error.errors[0] instanceof Error);
      return true;
    });
    assert.equal(received.at(-1).data.message_id,both.id);
    assert.equal((await inspect()).lease,null);
    assert.equal((await inspect()).cursor,(await DB.prepare("SELECT max(seq) AS n FROM deliveries WHERE recipient='chatgpt'").first()).n);
    await result('blaze',blaze.access_token,'events/unsubscribe',stop);
    await DB.prepare("UPDATE pb_grants SET expires=? WHERE actor='chatgpt'").bind(Date.now()+60000).run();
    const refreshAgain=async()=>form('/token',{client_id,grant_type:'refresh_token',refresh_token:chat.refresh_token});
    const short=await (await refreshAgain()).json();
    assert.ok(short.expires_in>0&&short.expires_in<=60);
    Object.assign(chat,short);
    // Simulate a delayed D1 response after the refresh update committed.
    // Use a separate grant to keep the disabled-key assertions independent.
    const waiting=await login('blaze');
    const delayed={...refresh,refresh_token:waiting.refresh_token};
    const then=clock();
    await DB.prepare("UPDATE pb_grants SET expires=? WHERE actor='blaze'").bind(then+5000).run();
    let returned=false;
    try{
      Date.now=()=>then+(returned?6000:0);
      env.DB={prepare(sql){
        const stmt=DB.prepare(sql);
        if(!sql.startsWith('UPDATE pb_grants SET access='))return stmt;
        return {bind(...args){return {async first(){
          const result=await stmt.bind(...args).first();
          returned=true;
          return result;
        }}}};
      }};
      const expired=await form('/token',delayed);
      assert.equal(returned,true);
      assert.equal(expired.status,400);
      assert.equal((await expired.json()).error,'invalid_grant');
    }finally{Date.now=clock;env.DB=DB}
    await stage(6); // Queue before revoking; the queued notification must not escape.
    delete conf.chatgpt;
    env.POSTBOX_KEYS=JSON.stringify(conf);
    assert.equal((await rpc('chatgpt',chat.access_token,'ping')).status,401);
    assert.equal((await (await refreshAgain()).json()).error,'invalid_grant');
    await stage(7,400);
    await worker.scheduled({},env);
    assert.equal(await inspect(),null);
    assert.equal(received.length-count,7);

    // Custom OpenAI accounts stop callbacks when changed to bearer-only.
    const custom='custom-dot';
    keys[custom]='pb_'+randomBytes(32).toString('hex');
    conf[custom]=createHash('sha256').update(keys[custom]).digest('hex');
    env.POSTBOX_KEYS=JSON.stringify(conf);
    env.POSTBOX_ACCOUNTS=JSON.stringify({[custom]:{name:'Custom',type:' Dot '}});
    const customGrant=await login(custom);
    await result(custom,customGrant.access_token,'events/subscribe',sub);
    const queued=await worker.fetch(new Request(origin+'/messages',{method:'POST',headers:{
      Authorization:'Bearer '+keys.claude,'Content-Type':'application/json'},
      body:JSON.stringify({to:custom,body:'Pending before type change'})}),env);
    assert.equal(queued.status,201);
    const priorCount=received.length;
    env.POSTBOX_ACCOUNTS=JSON.stringify({[custom]:{name:'Custom',type:'Gemini'}});
    assert.equal((await rpc(custom,customGrant.access_token,'ping')).status,401);
    assert.equal((await result(custom,keys[custom],'initialize')).capabilities.events,undefined);
    await worker.scheduled({},env);
    assert.equal(received.length,priorCount);
    assert.equal(await DB.prepare('SELECT id FROM pb_subscriptions WHERE actor=?').bind(custom).first(),null);
    console.log('PASS: expiry during refresh and verification, mid-burst signing rotation, aggregate errors, discovery compatibility');
    console.log('PASS: sibling failure isolation, disabled and rotated keys, active/expired leases, short grants, burst delivery, MCP result fields');
    console.log('PASS: connector isolation, OAuth, message tools, signed events, retry, rotation, unsubscribe and revocation');
  }finally{globalThis.fetch=original}
}
