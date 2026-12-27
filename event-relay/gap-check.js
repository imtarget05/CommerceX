import pg from 'pg'
import {pathToFileURL} from 'node:url'

export async function detectCheckoutOutboxGap(db) {
  const {rows} = await db.query(`
    SELECT i.scope, i.response->>'order_id' AS order_id, item.item_id,
           i.updated_at AS completed_at, now()-i.updated_at AS gap_age
    FROM commerce_idempotency i
    LEFT JOIN commerce_checkout_snapshot snapshot ON snapshot.order_id=i.response->>'order_id'
    LEFT JOIN LATERAL (
      SELECT unnest(snapshot.line_ids) AS item_id
      UNION ALL
      SELECT oi.item_id FROM order_item oi WHERE snapshot.order_id IS NULL
        AND oi.order_id=i.response->>'order_id' AND oi.version=1
    ) item ON true
    LEFT JOIN commerce_outbox b ON b.business_key='completed:'||(i.response->>'order_id')||':'||item.item_id
    WHERE i.scope LIKE 'cart-complete:%' AND i.status='completed'
      AND i.response_status=200 AND b.event_id IS NULL
    UNION ALL
    SELECT i.scope, link.order_id, NULL, NULL, now()-i.updated_at
    FROM commerce_idempotency i JOIN order_cart link
      ON i.scope='cart-complete:'||link.cart_id AND link.deleted_at IS NULL
    WHERE i.status='processing' AND i.updated_at < now()-interval '5 minutes'
    ORDER BY gap_age DESC
  `)
  return rows
}

export async function detectUnpublishedOutbox(db, sinceMinutes = 60) {
  // Outbox events ready but not published within SLA = stuck
  const { rows } = await db.query(`
    SELECT event_id, business_key, topic, attempts, available_at,
           (now() - available_at) AS stuck_age
    FROM commerce_outbox
    WHERE published_at IS NULL
      AND available_at <= now() - make_interval(mins => $1::int)
    ORDER BY available_at
  `, [sinceMinutes])
  return rows
}

export async function detectPaymentOutboxGap(db, sinceMinutes = 5) {
  const {rows} = await db.query(`
    WITH movements AS (
      SELECT 'payment.captured' AS kind,c.id,c.payment_id,c.created_at
      FROM capture c WHERE c.deleted_at IS NULL
      UNION ALL
      SELECT 'payment.refunded',r.id,r.payment_id,r.created_at
      FROM refund r WHERE r.status='succeeded' AND r.deleted_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM commerce_refund_execution e
          JOIN commerce_refund_approval a ON a.id=e.approval_id
          WHERE e.request_key=r.idempotency_key AND a.payment_id=r.payment_id
            AND (a.status IS DISTINCT FROM 'completed'
              OR a.response->>'refund_id' IS DISTINCT FROM r.id)
        )
    ), links AS (
      SELECT payment_collection_id,min(order_id) AS order_id
      FROM order_payment_collection WHERE deleted_at IS NULL
      GROUP BY payment_collection_id HAVING count(DISTINCT order_id)=1
    )
    SELECT m.kind,m.id AS movement_id,m.payment_id,l.order_id,
           CASE WHEN l.order_id IS NULL THEN 'missing_or_ambiguous_order_link'
                ELSE 'ready_unprojected' END AS reason,
           now()-m.created_at AS gap_age
    FROM movements m JOIN payment p ON p.id=m.payment_id
    LEFT JOIN links l ON l.payment_collection_id=p.payment_collection_id
    LEFT JOIN commerce_outbox b ON b.business_key=m.kind||':'||m.id
    WHERE p.provider_id='pp_payment-simulator_payment-simulator'
      AND p.deleted_at IS NULL AND b.event_id IS NULL
      AND m.created_at <= now()-make_interval(mins => $1::int)
    ORDER BY m.created_at,m.id
  `, [sinceMinutes])
  return rows
}

export async function detectConflicts(db) {
  const { rows } = await db.query(`
    SELECT event_id, topic, partition_id, kafka_offset, reason,
           COUNT(*) AS conflict_count
    FROM commerce_event_conflicts
    GROUP BY event_id, topic, partition_id, kafka_offset, reason
    ORDER BY conflict_count DESC
  `)
  return rows
}

export async function getGapReport(db, sinceMinutes = 60, includePaymentGaps = false) {
  const [gap, stuck, conflicts, paymentGap] = await Promise.all([
    detectCheckoutOutboxGap(db),
    detectUnpublishedOutbox(db, sinceMinutes),
    detectConflicts(db),
    includePaymentGaps ? detectPaymentOutboxGap(db, sinceMinutes) : Promise.resolve([])
  ])
  return { gap, stuck, conflicts, paymentGap, checkedAt: new Date().toISOString() }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.DATABASE_URL) throw new Error('missing DATABASE_URL')
  const url = new URL(process.env.DATABASE_URL)
  if (url.hostname !== '127.0.0.1') throw new Error('must use local DB')
  const db = new pg.Client({connectionString: process.env.DATABASE_URL})
  await db.connect()
  try {
    const report = await getGapReport(db, 60, process.env.CHECK_PAYMENT_GAPS === '1')
    console.log(JSON.stringify(report, null, 2))
    if (report.gap.length > 0) {
      console.error(`ALERT: ${report.gap.length} checkout-outbox gap(s) detected`)
      process.exit(1)
    }
    if (report.stuck.length > 0) {
      console.error(`ALERT: ${report.stuck.length} stuck outbox event(s)`)
      process.exit(1)
    }
    if (report.paymentGap.length > 0) {
      console.error(`ALERT: ${report.paymentGap.length} payment-outbox gap(s) detected`)
      process.exit(1)
    }
    if (report.conflicts.length > 0) {
      console.error(`ALERT: ${report.conflicts.length} event conflict(s) quarantined`)
      process.exit(1)
    }
    console.log('OK: no checkout-outbox gaps, stuck events, or conflicts')
  } finally {
    await db.end()
  }
}
