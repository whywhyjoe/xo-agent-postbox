// Always force the example configuration and an isolated local D1 database.
import {createRequire} from 'node:module';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {verify} from './contract.js';
const {getPlatformProxy}=createRequire(import.meta.url)('wrangler');
const configPath='wrangler.example.json';
const config=JSON.parse(readFileSync(configPath));
if(config.d1_databases[0].remote || config.d1_databases[0].database_id!=='00000000-0000-0000-0000-000000000000')throw Error('Use the original local D1 test config.');
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const path=mkdtempSync(join(tmpdir(),'postbox-test-'));
const proxy=await getPlatformProxy({configPath,persist:{path}});
try{
  const db=proxy.env.DB;
  const sql=readFileSync('migrations/0001_mail.sql','utf8')+readFileSync('migrations/0002_connectors.sql','utf8');
  await db.batch(sql.split(';').filter(s=>s.trim()).map(s=>db.prepare(s)));
  await verify(db);
  console.log('PASS: HTTP contract, Wrangler local D1 binding');
}finally{await proxy.dispose(); rmSync(path,{recursive:true,force:true,maxRetries:3})}
