const dayMs=86400000;
const threadBatch=25;
const receiptBatch=250;

function cutoff(env,name,fallback,now){
  const raw=env['POSTBOX_RETENTION_'+name+'_DAYS']??String(fallback);
  if(!/^(0|[1-9][0-9]{0,4})$/.test(raw))throw Error('Invalid Postbox retention configuration.');
  return Number(raw)===0?null:new Date(now-Number(raw)*dayMs).toISOString();
}

// Evaluate eligibility and active webhook protection in the same statement as pruning.
// Receipts and deliveries are handled by the message delete trigger in that transaction.
const eligible=`
  SELECT root.id
  FROM messages root
  WHERE root.root IS NULL AND NOT EXISTS (
    SELECT 1
    FROM messages member LEFT JOIN deliveries d ON d.message_id=member.id
    WHERE coalesce(member.root,member.id)=root.id AND (
      (CASE d.status WHEN 'done' THEN d.done_at<=?
                     WHEN 'read' THEN member.sent<=?
                     WHEN 'unread' THEN member.sent<=? END) IS NOT 1
      OR EXISTS (
        SELECT 1 FROM pb_subscriptions s
        WHERE s.actor=d.recipient AND s.cursor<d.seq AND (s.expires>? OR s.lease_until>?)
      )
    )
  )
`;

export async function runRetention(env,now=Date.now()){
  const mode=env.POSTBOX_RETENTION_MODE??'off';
  if(mode==='off')return;
  if(mode!=='preview'&&mode!=='purge')throw Error('Invalid Postbox retention mode.');
  const args=[
    cutoff(env,'DONE',30,now),
    cutoff(env,'READ',180,now),
    cutoff(env,'UNREAD',365,now),
    now,now
  ];
  const stmt=(sql,...values)=>env.DB.prepare(sql).bind(...values);
  if(mode==='preview'){
    const {threads,messages,oldest}=await stmt(`
      WITH eligible AS MATERIALIZED (${eligible})
      SELECT (SELECT count(*) FROM eligible) AS threads,count(*) AS messages,min(m.sent) AS oldest
      FROM eligible e JOIN messages m ON coalesce(m.root,m.id)=e.id
    `,...args).first();
    return {threads,messages,oldestAgeDays:oldest===null?null:Math.floor((now-Date.parse(oldest))/dayMs)};
  }
  await env.DB.batch([
    stmt(`
      WITH batch AS MATERIALIZED (${eligible} ORDER BY root.id LIMIT ?)
      DELETE FROM messages WHERE coalesce(root,id) IN (SELECT id FROM batch)
    `,...args,threadBatch),
    stmt(`
      DELETE FROM pb_message_receipts WHERE rowid IN (
        SELECT rowid FROM pb_message_receipts WHERE expires<=? ORDER BY expires LIMIT ?
      )
    `,Math.floor(now/1000),receiptBatch)
  ]);
}
