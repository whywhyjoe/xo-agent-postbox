import {randomBytes,randomInt,createHash} from 'node:crypto';
import {mkdirSync,writeFileSync,existsSync,readFileSync,mkdtempSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {defaults,registry,accountId,resolveAccount} from '../src/accounts.js';
import {withProfileLock} from '../skills/postbox/scripts/profile.mjs';

const alphabets={hex:'0123456789abcdef',alphanumeric:'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',base64url:'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'};
const digest=key=>createHash('sha256').update(key).digest('hex');
export function makeKey(length=64,alphabet='hex'){
  if(!Object.hasOwn(alphabets,alphabet))throw Error('Choose hex, alphanumeric or base64url.');
  const chars=alphabets[alphabet];
  if(!Number.isInteger(length)||length<32||length>512||length*Math.log2(chars.length)<128)throw Error('Key length must be 32–512 random characters with at least 128 bits of entropy.');
  return 'pb_'+Array.from({length},()=>chars[randomInt(chars.length)]).join('');
}
export function generate(){
  const keys={},digests={};
  for(const actor of Object.keys(defaults)){
    keys[actor]=makeKey();
    digests[actor]=digest(keys[actor]);
  }
  return {keys,secrets:{POSTBOX_KEYS:JSON.stringify(digests)}};
}
const save=(file,data)=>writeFileSync(file,JSON.stringify(data,null,2)+'\n',{mode:0o600,flag:'wx'});
export function stageChange({keys,secrets},command,id,{name,type,length=64,alphabet='hex'}={}){
  if(!accountId.test(id??''))throw Error('Use a lowercase routing ID starting with a letter.');
  const previous=registry(secrets);
  const existing=resolveAccount(previous,id);
  if(command==='add'&&existing)throw Error('Account already exists.');
  if(command!=='add'&&command!=='rotate')throw Error('Expected add or rotate.');
  if(command==='rotate'&&existing)id=existing;
  if(command==='rotate'&&!previous.get(id)?.configured)throw Error('Account not active.');
  const nextKeys={...keys},digests=JSON.parse(secrets.POSTBOX_KEYS),meta=JSON.parse(secrets.POSTBOX_ACCOUNTS??'{}');
  if(command==='add')meta[id]={name,type};
  else if(name!==undefined||type!==undefined)throw Error('Rotation does not change account metadata.');
  nextKeys[id]=makeKey(length,alphabet);digests[id]=digest(nextKeys[id]);
  const nextSecrets={...secrets,POSTBOX_KEYS:JSON.stringify(digests),POSTBOX_ACCOUNTS:JSON.stringify(meta)};
  registry(nextSecrets);
  return {keys:nextKeys,secrets:nextSecrets};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [command,id,...args]=process.argv.slice(2);
  if(command==='enrollment'){
    if(!id||args.length)throw Error('Use enrollment <new-private-key-file>.');
    const file=resolve(id),workerFile=file+'.secrets.json';
    await withProfileLock(file,()=>{
      if(existsSync(file)||existsSync(workerFile))throw Error('Choose a fresh enrollment key path.');
      const key='pe_'+randomBytes(32).toString('hex');
      writeFileSync(file,key+'\n',{mode:0o600,flag:'wx'});
      save(workerFile,{POSTBOX_ENROLLMENT_DIGEST:digest(key)});
    });
    console.log('Wrote a private enrollment key and its separate Worker digest file.');
  }else if(command==='google-oauth'){
    if(!id||args.length)throw Error('Use google-oauth <new-private-secret-json>.');
    const file=resolve(id);
    await withProfileLock(file,()=>save(file,{POSTBOX_GOOGLE_CLIENT_SECRET:randomBytes(32).toString('hex')}));
    console.log('Wrote a private Google OAuth client secret file.');
  }else if(!command){
    mkdirSync('.local',{recursive:true,mode:0o700});
    if(['.local/clients.json','.local/worker-secrets.json'].some(existsSync))throw Error('Existing files detected. Refusing to rotate or overwrite keys.');
    const {keys,secrets}=generate();
    save('.local/clients.json',keys);save('.local/worker-secrets.json',secrets);
    console.log('Generated legacy local credentials. Only digests go to the Worker. Keep .local private.');
  }else{
    const opts={};
    for(let i=0;i<args.length;i+=2){
      const flag=args[i],value=args[i+1];
      if(!['--name','--type','--length','--alphabet'].includes(flag)||value===undefined||Object.hasOwn(opts,flag.slice(2)))throw Error('Invalid or duplicate option.');
      opts[flag.slice(2)]=flag==='--length'?Number(value):value;
    }
    const keys=JSON.parse(readFileSync('.local/clients.json','utf8')),secrets=JSON.parse(readFileSync('.local/worker-secrets.json','utf8'));
    const next=stageChange({keys,secrets},command,id,opts);
    const dir=mkdtempSync('.local/staged-');
    save(dir+'/clients.json',next.keys);save(dir+'/worker-secrets.json',next.secrets);
    console.log('Staged account change in '+dir+'. No live changes. Verify deployment target and current secrets, then apply and promote the staged files. Never commit or share them.');
  }
}
