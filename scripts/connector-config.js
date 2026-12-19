// Prepare a separate config for a previously deployed REST pilot. Never touch the original.
import {readFileSync,writeFileSync} from 'node:fs';
const load=file=>JSON.parse(readFileSync(file,'utf8'));
const current=load('wrangler.json'),example=load('wrangler.example.json');
const db=current.d1_databases?.[0];
if(current.name!=='postbox-pilot'||current.main!==example.main||current.d1_databases.length!==1||
  db.binding!=='DB'||db.database_name!==current.name||!db.database_id||db.database_id===example.d1_databases[0].database_id||
  current.routes||current.route||current.env||current.vars||current.triggers?.crons?.some(c=>!example.triggers.crons.includes(c)))
  throw Error('Unexpected deployment settings. Check the existing pilot configuration.');
current.triggers=example.triggers;
current.compatibility_flags=[...new Set([...(current.compatibility_flags||[]),...example.compatibility_flags])];
writeFileSync('wrangler.connectors.json',JSON.stringify(current,null,2)+'\n',{flag:'wx'});
console.log('Prepared a separate deployment config for the existing postbox-pilot binding.');
