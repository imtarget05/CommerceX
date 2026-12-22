import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import Ajv from 'ajv/dist/2020.js'
import formats from 'ajv-formats'
import pg from 'pg'
import { Kafka } from 'kafkajs'

const ajv = new Ajv({strict: false})
formats(ajv)
export const valid = ajv.compile(JSON.parse(readFileSync(new URL('./canonical_event.schema.json', import.meta.url))))

export async function reconcileSimulatorPayments(db) {
  const sql = readFileSync(new URL('./reconcile-payments.sql', import.meta.url), 'utf8')
  return (await db.query(sql)).rowCount
}

export async function reconcileCancellations(db) {
  const sql = readFileSync(new URL('./reconcile-cancellations.sql', import.meta.url), 'utf8')
  return (await db.query(sql)).rowCount
}

export async function publishOne(db, producer, afterSend = () => {}) {
  const { rows: [row] } = await db.query(`
    UPDATE commerce_outbox SET lease=gen_random_uuid(), attempts=attempts+1,
      available_at=now()+interval '60 seconds'
    WHERE event_id=(SELECT event_id FROM commerce_outbox
      WHERE published_at IS NULL AND available_at<=now()
      ORDER BY available_at,event_id LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING event_id,lease,body,topic`)
  if (!row) return false
  const body = {...row.body,event_id:row.event_id}
  if (!valid(body)) throw new Error('invalid canonical event')
  await producer.send({topic:row.topic,acks:-1,messages:[{
    key:JSON.stringify([body.tenant_id,body.aggregate_id]),value:JSON.stringify(body)
  }]})
  await afterSend()
  const result = await db.query(`UPDATE commerce_outbox SET published_at=now(),lease=NULL
    WHERE event_id=$1 AND lease=$2`, [row.event_id,row.lease])
  if (!result.rowCount) throw new Error('lost outbox lease')
  return true
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.DATABASE_URL || !process.env.KAFKA_BOOTSTRAP_SERVERS) throw new Error('missing relay configuration')
  const db = new pg.Pool({connectionString:process.env.DATABASE_URL})
  const producer = new Kafka({brokers:process.env.KAFKA_BOOTSTRAP_SERVERS.split(',')}).producer({allowAutoTopicCreation:false})
  try {
    await producer.connect()
    if (process.env.RECONCILE_SIMULATOR_PAYMENTS === '1') {
      await reconcileSimulatorPayments(db)
    }
    while (await publishOne(db,producer)) continue
    if (process.env.RECONCILE_CANCELLATIONS === '1') {
      await reconcileCancellations(db)
      while (await publishOne(db,producer)) continue
    }
  } finally {
    await producer.disconnect()
    await db.end()
  }
}
