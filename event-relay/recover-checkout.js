// Repair only abandoned claims with exactly one live cart link. The status
// update fires the same outbox trigger as the HTTP checkout retry.
export async function recoverCheckout(db) {
  const result = await db.query(`
    WITH abandoned AS (
      SELECT i.scope, i.request_key, linked.order_id
      FROM commerce_idempotency i
      JOIN LATERAL (
        SELECT min(c.order_id) AS order_id FROM order_cart c
        WHERE c.cart_id=substr(i.scope,length('cart-complete:')+1)
          AND c.deleted_at IS NULL HAVING count(*)=1
      ) linked ON true
      JOIN "order" o ON o.id=linked.order_id AND o.deleted_at IS NULL
      WHERE i.scope LIKE 'cart-complete:%' AND i.status='processing'
        AND i.updated_at < now()-interval '5 minutes'
        AND i.attempt < 3
        AND EXISTS (
          SELECT 1 FROM public.order_payment_collection opc
          JOIN public.payment_session ps ON ps.payment_collection_id=opc.payment_collection_id
          JOIN public.payment p ON p.payment_session_id=ps.id
            AND p.payment_collection_id=ps.payment_collection_id
          WHERE opc.order_id=linked.order_id AND opc.deleted_at IS NULL
            AND ps.status='authorized' AND ps.deleted_at IS NULL
            AND p.deleted_at IS NULL AND p.canceled_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM public.refund r
                            WHERE r.payment_id=p.id AND r.deleted_at IS NULL)
        )
        AND NOT EXISTS (SELECT 1 FROM commerce_checkout_legacy l WHERE l.order_id=linked.order_id)
        AND EXISTS (SELECT 1 FROM pg_trigger
          WHERE tgrelid='commerce_idempotency'::regclass AND tgname='commerce_checkout_outbox'
          AND tgenabled IN ('O','A'))
      ORDER BY i.updated_at, i.scope, i.request_key
      LIMIT 1 FOR UPDATE OF i SKIP LOCKED
    )
    UPDATE commerce_idempotency i SET status='completed', response_status=200,
      response=jsonb_build_object('type','order','order_id',a.order_id),updated_at=now()
    FROM abandoned a WHERE i.scope=a.scope AND i.request_key=a.request_key
      AND i.status='processing'
  `)
  return result.rowCount
}
