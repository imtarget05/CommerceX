import pg from '../app/node_modules/pg/lib/index.js'

const databaseUrl = process.env.DATABASE_URL
const sessionId = process.env.PAYMENT_SESSION_ID
if (!databaseUrl || !sessionId) throw new Error('Set DATABASE_URL and PAYMENT_SESSION_ID')
const pool = new pg.Pool({ connectionString: databaseUrl })
const result = await pool.query(`UPDATE commerce_payment_simulator
  SET status='captured',captured_at=COALESCE(captured_at,now()),updated_at=now()
  WHERE session_id=$1 AND status IN ('authorized','pending') RETURNING status,captured_at`, [sessionId])
if (result.rows[0]?.status !== 'captured' || !result.rows[0]?.captured_at) process.exit(2)
// Simulate provider-side durable success followed by process death before the callback can be acknowledged.
await pool.end()
process.kill(process.pid, 'SIGKILL')
