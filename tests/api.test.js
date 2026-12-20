import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {verify} from './contract.js';
import {runRetention} from '../src/retention.js';
import {verifyRetention} from './retention.js';
import {verifyManagedAccounts} from './managed-accounts.js';
import {verifyGoogleOAuth} from './google-oauth.js';
import {generate} from '../scripts/keys.js';
import {registry,openaiAccount} from '../src/accounts.js';

test('starter names are neutral and display names do not change routing',()=>{
  const {keys,secrets}=generate();
  const ids=['chatgpt','claude','dot','duet'];
  assert.deepEqual(Object.keys(keys).sort(),ids);
  assert.deepEqual([...registry(secrets).keys()].sort(),ids);
  const partial=registry({POSTBOX_KEYS:JSON.stringify({claude:'b'.repeat(64)})});
  assert.deepEqual([...partial.keys()].sort(),ids);
  const env={...secrets,POSTBOX_ACCOUNTS:JSON.stringify({
    dot:{name:'Scout',type:'Dot'},duet:{name:'Echo',type:'Duet'}
  })};
  const accounts=registry(env);
  assert.equal(accounts.get('dot').name,'Scout');
  assert.equal(accounts.get('duet').name,'Echo');
  for(const id of ['dot','duet']){
    assert.equal(accounts.get(id).address,id);
    assert.equal(accounts.get(id).digest,registry(secrets).get(id).digest);
  }
  assert(openaiAccount(env,'dot'));
});

test('existing Dot credentials, connector identity and alias survive an upgrade',()=>{
  const env={POSTBOX_KEYS:JSON.stringify({blaze:'a'.repeat(64)})};
  assert(openaiAccount(env,'blaze'));
  assert(!registry(env).has('dot'));
  env.POSTBOX_ACCOUNTS=JSON.stringify({blaze:{name:'Custom',type:'Dot',address:'dot'}});
  const account=registry(env).get('blaze');
  assert.equal(account.address,'dot');
  assert.equal(account.digest,'a'.repeat(64));
  assert.equal(account.name,'Custom');
});

function fixture(){
  const sql=new DatabaseSync(':memory:');
  sql.exec(readFileSync('migrations/0001_mail.sql','utf8'));
  sql.exec(readFileSync('migrations/0002_connectors.sql','utf8'));
  const DB={
    prepare(query){
      const stmt=sql.prepare(query); let values=[];
      return {bind(...args){values=args;return this},first(){return stmt.get(...values)??null},
        all(){return {results:stmt.all(...values)}},run(){return stmt.run(...values)}};
    },
    batch(ops){
      sql.exec('BEGIN');
      try{const r=ops.map(op=>op.all());sql.exec('COMMIT');return r}
      catch(e){sql.exec('ROLLBACK');throw e}
    }
  };
  return {sql,DB};
}

test('Postbox HTTP contract, retention and managed accounts on SQLite',async()=>{
  const {sql,DB}=fixture();
  try{
    sql.exec(readFileSync('migrations/0003_retention.sql','utf8'));
    sql.exec(readFileSync('migrations/0004_managed_accounts.sql','utf8'));
    await verify(DB);
    await verifyRetention(DB);
    await verifyManagedAccounts(DB);
  }finally{sql.close()}
});

test('Gemini OAuth consent, MCP read and reply, renewal and disconnect on SQLite', async () => {
  const {sql, DB} = fixture();
  try {
    sql.exec(readFileSync('migrations/0003_retention.sql', 'utf8'));
    sql.exec(readFileSync('migrations/0004_managed_accounts.sql', 'utf8'));
    await verifyGoogleOAuth(DB);
  } finally { sql.close(); }
});

test('Retention migration gives legacy done deliveries a full window',async()=>{
  const {sql,DB}=fixture();
  try{
    sql.exec(`
      INSERT INTO messages(sender,recipient,cc,priority,body,data,attachments,sent,attempt,retry_key)
        VALUES('chatgpt','claude','[]','normal','legacy','{}','[]','2020-01-01T00:00:00.000Z','one','one');
      INSERT INTO deliveries(message_id,recipient,status) VALUES(1,'claude','done'),(1,'duet','read');
    `);
    const dbClock=sql.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS now");
    const before=dbClock.get().now;
    sql.exec(readFileSync('migrations/0003_retention.sql','utf8'));
    const [done,read]=sql.prepare('SELECT status,done_at FROM deliveries ORDER BY seq').all();
    assert.equal(done.status,'done');
    assert(done.done_at>=before && done.done_at<=dbClock.get().now,'Legacy done timestamp starts at migration time');
    assert.equal(read.status,'read');
    assert.equal(read.done_at,null);
    await runRetention({DB,POSTBOX_RETENTION_MODE:'purge',POSTBOX_RETENTION_DONE_DAYS:'1'});
    assert.equal(sql.prepare('SELECT count(*) AS count FROM messages').get().count,1);
  }finally{sql.close()}
});
