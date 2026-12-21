// Build a compatibility Worker locally. Existing schema and notification
// decisions must survive a code rollback. Never run a down migration.
import {mkdirSync,writeFileSync,copyFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {resolve,join} from 'node:path';
const [, ,base,destination]=process.argv;
if(!/^[a-f0-9]{40}$/.test(base??'')||!destination)
  throw Error('Supply a verified full base commit and a new output directory.');
const git=(...args)=>execFileSync('git',args);
git('merge-base','--is-ancestor',base,'HEAD');
const out=resolve(destination);
mkdirSync(out,{mode:0o700});
writeFileSync(join(out,'package.json'),'{"type":"module"}\n');
for(const file of ['accounts','auth','google-oauth','mcp','retention'])
  writeFileSync(join(out,file+'.js'),git('show',base+':src/'+file+'.js'));
writeFileSync(join(out,'base-worker.js'),git('show',base+':src/worker.js'));
for(const file of ['events','modes','scheduled'])
  copyFileSync('src/'+file+'.js',join(out,file+'.js'));
const worker=join(out,'worker.js');
writeFileSync(worker,`import base from './base-worker.js';
import {scheduled} from './scheduled.js';
export default {...base,scheduled};
`);
execFileSync(process.execPath,['--experimental-sqlite','--test','--test-name-pattern','G18','tests/events.test.js'],
  {stdio:'inherit',env:{...process.env,POSTBOX_ROLLBACK_MODULE:worker}});
console.log('Compatibility source tested at',worker);
