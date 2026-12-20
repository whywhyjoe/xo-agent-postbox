import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';

export function database(path=':memory:',migrations='migrations'){
  const sql=new DatabaseSync(path);
  if(migrations)for(const file of readdirSync(migrations).filter(f=>f.endsWith('.sql')).sort())
    sql.exec(readFileSync(migrations+'/'+file,'utf8'));
  const queries=[];
  const DB={
    prepare(query){
      const stmt=sql.prepare(query);
      let args=[];
      const record=()=>queries.push(query);
      return {
        bind(...values){args=values;return this},
        first(){record();return stmt.get(...args)??null},
        all(){record();return {results:stmt.all(...args)}},
        run(){record();return stmt.run(...args)}
      };
    },
    batch(ops){
      sql.exec('BEGIN');
      try{const results=ops.map(op=>op.all());sql.exec('COMMIT');return results}
      catch(error){sql.exec('ROLLBACK');throw error}
    }
  };
  return {sql,DB,queries};
}
