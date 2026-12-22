import { valid } from './publish.js'

export async function receive(db, {topic,partition,message}) {
  const body = JSON.parse(message.value.toString())
  if (!valid(body)) throw new Error('invalid canonical event')
  const args = [body.event_id, JSON.stringify(body)]
  const result = await db.query('INSERT INTO commerce_inbox(event_id,body) VALUES($1,$2) ON CONFLICT DO NOTHING',args)
  if (result.rowCount) return 'accepted'
  const same = await db.query('SELECT 1 FROM commerce_inbox WHERE event_id=$1 AND body=$2::jsonb',args)
  if (same.rowCount) return 'duplicate'
  await db.query(`INSERT INTO commerce_event_conflicts VALUES($1,$2,$3,$4,'payload_mismatch')
      ON CONFLICT DO NOTHING`,[body.event_id,topic,partition,message.offset])
  return 'conflict'
}
