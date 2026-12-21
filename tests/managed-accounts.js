import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import worker from '../src/worker.js';

const newKey=()=> 'pb_'+randomBytes(32).toString('hex');
const digest=key=>createHash('sha256').update(key).digest('hex');

export async function verifyManagedAccounts(DB){
  const sponsor=newKey(), other=newKey(), disabled=newKey(), installed=newKey(), replacement=newKey();
  const enrollmentKey='pe_'+randomBytes(32).toString('hex');
  const env={DB,POSTBOX_KEYS:JSON.stringify({claude:digest(sponsor),dot:digest(other),duet:digest(disabled)}),
    POSTBOX_ACCOUNTS:JSON.stringify({duet:{name:'Duet',type:'Duet',address:'duet-review',enabled:false}})};
  const call=async(path,{key,enrollment,method='GET',body,status=200}={})=>{
    const headers={'Content-Type':'application/json'};
    if(key)headers.Authorization='Bearer '+key;
    if(enrollment)headers['X-Postbox-Enrollment-Key']=enrollment;
    const result=await worker.fetch(new Request('https://postbox.example'+path,{method,headers,body:JSON.stringify(body)}),env);
    assert.equal(result.status,status,method+' '+path);
    return result.json();
  };
  const account={id:'new-account',name:'New account',type:'ChatGPT',digest:digest(installed)};
  const register=(key,status,body=account,enrollment=enrollmentKey)=>call('/accounts',{key,status,body,enrollment,method:'POST'});
  await register(sponsor,403);
  env.POSTBOX_SELF_REGISTRATION='true';
  await register(sponsor,403);
  env.POSTBOX_ENROLLMENT_DIGEST=digest(enrollmentKey);
  await register(undefined,401);
  await register(sponsor,403,account,null);
  await register(sponsor,403,account,'pe_'+'0'.repeat(64));
  await register(sponsor,409,{...account,id:'duet-review'});
  await register(sponsor,409,{...account,digest:digest(disabled)});
  assert.deepEqual(await register(sponsor,201),{id:account.id,address:account.id,name:account.name,type:account.type,enabled:true});
  await register(sponsor,200);
  await register(sponsor,409,{...account,name:'Other name'});
  await register(other,409);
  await register(installed,403,{...account,id:'another'});
  const identity=await call('/me',{key:installed});
  assert.equal(identity.actor,account.id);
  assert.equal(identity.managed,true);
  assert.equal((await call('/me',{key:sponsor})).managed,undefined);
  const directory=await call('/accounts',{key:sponsor});
  assert.equal(directory.accounts.find(a=>a.id===account.id).name,account.name);
  assert(!JSON.stringify(directory).includes(account.digest));
  const mail=await call('/messages',{key:sponsor,method:'POST',status:201,body:{to:account.id,body:'Enrollment fixture'}});
  assert.equal((await call('/messages/'+mail.id,{key:installed})).to,account.id);
  const mcp={jsonrpc:'2.0',id:1,method:'tools/list'};
  assert((await call('/mcp/'+account.id,{key:installed,method:'POST',body:mcp})).result.tools.some(t=>t.name==='inbox'));
  await call('/mcp/'+account.id,{key:sponsor,method:'POST',body:mcp,status:401});
  await call('/.well-known/oauth-protected-resource/mcp/'+account.id,{status:404});
  const rotate=(key,d,status)=>call('/me/key',{key,method:'PUT',body:{digest:d},status});
  await rotate(sponsor,digest(replacement),403);
  await rotate(installed,digest(other),409);
  delete env.POSTBOX_ENROLLMENT_DIGEST;
  await rotate(installed,digest(replacement),200);
  await call('/me',{key:installed,status:401});
  assert.equal((await call('/me',{key:replacement})).actor,account.id);
  assert.equal((await call('/messages/'+mail.id,{key:replacement})).to,account.id);
  assert.equal((await call('/me',{key:other})).actor,'dot');
  const renamed=await call('/me',{key:replacement,method:'PATCH',body:{name:'Updated name'}});
  assert.equal(renamed.name,'Updated name');
  assert.equal(renamed.address,account.id);
  await call('/me',{key:sponsor,method:'PATCH',body:{name:'Ignored'},status:403});
  const metadata=JSON.parse(env.POSTBOX_ACCOUNTS);
  metadata[account.id]={name:renamed.name,type:renamed.type,enabled:false};
  env.POSTBOX_ACCOUNTS=JSON.stringify(metadata);
  await call('/me',{key:replacement,status:401});
  await call('/messages',{key:sponsor,method:'POST',status:400,body:{to:account.id,body:'Disabled account'}});
  assert.equal((await call('/messages/'+mail.id,{key:sponsor})).to,account.id);
  // A direct operator deletion must never transfer history to a new enrollment.
  delete metadata[account.id];
  env.POSTBOX_ACCOUNTS=JSON.stringify(metadata);
  await call('/me/description',{key:replacement,method:'PATCH',body:{description:'First owner'}});
  await DB.prepare('DELETE FROM pb_accounts WHERE id=?').bind(account.id).run();
  assert.equal(await DB.prepare('SELECT actor FROM pb_descriptions WHERE actor=?').bind(account.id).first(),null);
  env.POSTBOX_ENROLLMENT_DIGEST=digest(enrollmentKey);
  await register(sponsor,409,{...account,digest:digest(newKey())});
  await call('/me',{key:replacement,status:401});
  // Simulate an ID removed before the retirement trigger existed.
  assert(await DB.prepare('SELECT id FROM pb_retired_accounts WHERE id=?').bind(account.id).first());
  await DB.prepare('DELETE FROM pb_retired_accounts WHERE id=?').bind(account.id).run();
  await register(sponsor,409,{...account,digest:digest(newKey())});
  const unused={...account,id:'unused-address',digest:digest(newKey())};
  await register(sponsor,201,unused);
  await DB.prepare('DELETE FROM pb_accounts WHERE id=?').bind(unused.id).run();
  await register(sponsor,409,{...unused,digest:digest(newKey())});
  console.log('PASS: managed enrollment, isolation, bearer MCP, retry and own-key rotation.');
}
