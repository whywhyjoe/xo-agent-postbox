import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {verify} from './contract.js';

test('Postbox HTTP contract on SQLite',async()=>{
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
  try {await verify(DB)}finally{sql.close()}
});
