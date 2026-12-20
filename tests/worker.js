// Always force the example configuration and an isolated local D1 database.
import {createRequire} from 'node:module';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {verify} from './contract.js';
import {verifyRetention} from './retention.js';
import {verifyManagedAccounts} from './managed-accounts.js';
import {verifyGoogleOAuth} from './google-oauth.js';
import {verifyDescriptions} from './descriptions.js';
const configPath='wrangler.example.json';
const config=JSON.parse(readFileSync(configPath));
if(config.d1_databases[0].remote || config.d1_databases[0].database_id!=='00000000-0000-0000-0000-000000000000')throw Error('Use the original local D1 test config.');
const path=mkdtempSync(join(tmpdir(),'postbox-test-'));
process.env.XDG_CONFIG_HOME=path;
process.env.WRANGLER_SEND_METRICS='false';
let proxy;
try{
  const require=createRequire(import.meta.url);
  const {getPlatformProxy}=require('wrangler');
  const wrangler=join(dirname(require.resolve('wrangler/package.json')),'bin','wrangler.js');
  execFileSync(process.execPath,[wrangler,'d1','migrations','apply','DB','--local','--config',configPath,
    '--persist-to',path,'--force'],{stdio:'inherit'});
  proxy=await getPlatformProxy({configPath,remoteBindings:false,persist:{path:join(path,'v3')}});
  const db=proxy.env.DB;
  await verify(db);
  await verifyRetention(db);
  await verifyManagedAccounts(db);
  await verifyGoogleOAuth(db);
  await verifyDescriptions(db);
  console.log('PASS: HTTP contract, retention, managed accounts and Gemini OAuth, Wrangler local D1 binding');
}finally{await proxy?.dispose(); rmSync(path,{recursive:true,force:true,maxRetries:3})}
