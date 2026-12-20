// Registry metadata is separate from private key digests. Legacy IDs are reserved.
export const defaults=Object.freeze({
  chatgpt:{name:'ChatGPT',type:'ChatGPT'},
  dot:{name:'Dot',type:'Dot'},
  claude:{name:'Claude',type:'Claude'},
  duet:{name:'Duet',type:'Duet'}
});
export function resolveAccount(accounts,address){
  if(typeof address!=='string')return null;
  if(accounts.has(address))return address;
  return [...accounts.values()].find(a=>a.address===address)?.id??null;
}
export const accountId=/^[a-z][a-z0-9-]{0,63}$/;
export const keyPattern=/^pb_[A-Za-z0-9_-]{32,512}$/;
const digestPattern=/^[a-f0-9]{64}$/;
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
function invalid(){throw Error('Invalid account configuration');}
export function registry(env){
  const extra=JSON.parse(env.POSTBOX_ACCOUNTS??'{}'),keys=JSON.parse(env.POSTBOX_KEYS);
  if(!record(extra)||!record(keys)||!Object.keys(keys).length||
     new Set(Object.values(keys)).size!==Object.keys(keys).length)invalid();
  const all=new Map(Object.entries(defaults));
  // Older installations can already use "dot" as a custom ID or alias.
  // Keep their original starter slot without adding a second Dot.
  const legacy=Object.hasOwn(keys,'blaze')||Object.hasOwn(extra,'blaze');
  if(legacy){
    all.delete('dot');
    all.set('blaze',{name:'Dots',type:'Dot'});
  }
  for(const [id,meta] of Object.entries(extra)){
    if(!accountId.test(id)||!record(meta)||Object.keys(meta).some(k=>!['name','type','address','enabled'].includes(k))||
       typeof meta.name!=='string'||!meta.name.trim()||meta.name.length>120||
       typeof meta.type!=='string'||!meta.type.trim()||meta.type.length>40||
       (meta.address!==undefined&&(typeof meta.address!=='string'||!accountId.test(meta.address)))||
       (meta.enabled!==undefined&&typeof meta.enabled!=='boolean'))invalid();
    if(all.has(id)&&all.get(id).type!==meta.type.trim())invalid();
    all.set(id,{...meta,type:meta.type.trim()});
  }
  for(const [id,digest] of Object.entries(keys)){
    if(!all.has(id)||typeof digest!=='string'||!digestPattern.test(digest))invalid();
  }
  const addresses=new Set(all.keys());
  for(const [id,{address}] of all){
    if(address===undefined||address===id)continue;
    if(addresses.has(address))invalid();
    addresses.add(address);
  }
  return new Map([...all].map(([id,meta])=>[id,{
    id,address:meta.address??id,name:meta.name,type:meta.type,configured:meta.enabled!==false,
    enabled:meta.enabled!==false&&Object.hasOwn(keys,id),
    digest:meta.enabled!==false&&Object.hasOwn(keys,id)?keys[id]:null
  }]));
}
export function publicAccount({id,address,name,type,enabled}){return {id,address,name,type,enabled};}
export const managedAccount=row=>row&&({...row,address:row.id,enabled:true});
export function openaiAccount(env,id){
  const a=registry(env).get(id);
  return !!a&&['chatgpt','dot'].includes(a.type.trim().toLowerCase());
}
