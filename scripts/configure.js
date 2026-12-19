import {readFileSync,writeFileSync} from 'node:fs';
const [id,name='postbox-pilot']=process.argv.slice(2);
if(!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)||/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(id))
  throw Error('Pass the UUID of the newly created D1 database.');
if(!/^postbox-pilot(?:-[a-z0-9]{1,16})?$/.test(name))throw Error('Use postbox-pilot or postbox-pilot-<suffix>.');
const config=JSON.parse(readFileSync('wrangler.example.json'));
config.name=name;
Object.assign(config.d1_databases[0],{database_name:name,database_id:id});
writeFileSync('wrangler.json',JSON.stringify(config,null,2)+'\n',{flag:'wx'});
console.log('Wrote wrangler.json for '+name+'. Verify the account and D1 binding before remote operations.');
