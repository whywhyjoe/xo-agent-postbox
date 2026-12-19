import {randomBytes,createHash} from 'node:crypto';
import {mkdirSync,writeFileSync,existsSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

export function generate(){
  const keys={},digests={};
  for(const actor of ['chatgpt','blaze','claude','duet']){
    keys[actor]='pb_'+randomBytes(32).toString('hex');
    digests[actor]=createHash('sha256').update(keys[actor]).digest('hex');
  }
  return {keys,secrets:{POSTBOX_KEYS:JSON.stringify(digests)}};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  mkdirSync('.local',{recursive:true,mode:0o700});
  if(['.local/clients.json','.local/worker-secrets.json'].some(existsSync))throw Error('Existing files detected. Refusing to rotate or overwrite keys.');
  const {keys,secrets}=generate();
  const save=(file,data)=>writeFileSync(file,JSON.stringify(data,null,2)+'\n',{mode:0o600,flag:'wx'});
  save('.local/clients.json',keys);
  save('.local/worker-secrets.json',secrets);
  console.log('Generated four local credentials. Only the digests go to the Worker. Keep .local private.');
}
