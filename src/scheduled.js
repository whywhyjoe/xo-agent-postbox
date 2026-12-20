import {drain} from './events.js';
import {runRetention} from './retention.js';

// The compatibility build needs the same guarantee when a callback fails.
export async function scheduled(event,env){
  try{await drain(env,true)}
  finally{
    const preview=await runRetention(env);
    if(preview)console.log('Postbox retention preview',preview);
  }
}
