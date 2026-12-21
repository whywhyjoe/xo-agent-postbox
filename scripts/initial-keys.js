import {linkSync,unlinkSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {profileExists,readPrivate,saveProfile,withProfileLock} from '../skills/postbox/scripts/profile.mjs';

// Share the setup journal lock. Install complete files without replacing
// either partner, including if an older installer races this one.
export function initialKeys(generate){
  const journal='.local/setup-state.json';
  return withProfileLock(journal,()=>{
    if(profileExists(journal)){
      let saved;
      try{saved=JSON.parse(readPrivate(journal))}catch{}
      if(saved?.stage!=='configured'||Object.hasOwn(saved,'pair')||
         !/^[a-f0-9]{64}$/.test(saved.selection)||Object.keys(saved).length!==2)
        throw Error('Setup history is incomplete or credentials already existed. Restore the original journal and key pair.');
    }
    const clients='.local/clients.json',worker='.local/worker-secrets.json';
    if(profileExists(clients)||profileExists(worker))
      throw Error('Existing files detected. Recover the original pair. Refusing to rotate or overwrite keys.');
    const {keys,secrets}=generate();
    for(const [path,data] of [[clients,keys],[worker,secrets]]){
      const stage='.local/.setup-'+randomUUID();
      saveProfile(stage,data);
      try{linkSync(stage,path)}finally{unlinkSync(stage)}
    }
  });
}
