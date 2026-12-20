// The message attempt, delivery and budget decision commit in the same batch.
// SQLite's clock is stable throughout this statement, including the two probes.
// OFFSET bounds the work even on a mailbox with a very large recent history.
export const guardedInsert=`
  INSERT INTO deliveries(message_id,recipient,notify_root,notify_at,notify)
  SELECT id,?,coalesce(root,id),CAST(unixepoch('subsec')*1000 AS INTEGER),
    CASE WHEN EXISTS (
      SELECT 1 FROM deliveries
      WHERE recipient=? AND notify_root=coalesce(m.root,m.id)
        AND notify='eligible' AND notify_at>CAST(unixepoch('subsec')*1000 AS INTEGER)-600000
      LIMIT 1 OFFSET 7
    ) THEN ?||'thread'
    WHEN EXISTS (
      SELECT 1 FROM deliveries
      WHERE recipient=? AND notify='eligible'
        AND notify_at>CAST(unixepoch('subsec')*1000 AS INTEGER)-300000
      LIMIT 1 OFFSET 29
    ) THEN ?||'recipient'
    ELSE 'eligible' END
  FROM messages m WHERE attempt=?`;

export function delivery(db,who,attempt,mode){
  if(mode==='preview'||mode==='enforce'){
    const prefix=mode==='preview'?'preview-':'';
    return db.prepare(guardedInsert).bind(who,who,prefix,who,prefix,attempt);
  }
  return db.prepare('INSERT INTO deliveries(message_id,recipient) SELECT id,? FROM messages WHERE attempt=?').bind(who,attempt);
}
