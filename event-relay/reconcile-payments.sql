-- Read-only reconciliation of simulator records. Each immutable capture/refund
-- is its own aggregate. A late order link becomes visible on the next sweep.
WITH movements AS (
 SELECT 'payment.captured' AS kind,id,payment_id,amount,created_at FROM capture WHERE deleted_at IS NULL
 UNION ALL
 SELECT 'payment.refunded',r.id,r.payment_id,r.amount,r.created_at FROM refund r
 WHERE r.status='succeeded' AND r.deleted_at IS NULL
 -- Medusa writes the refund before finalizing its approval. Do not consume the
 -- immutable outbox key until that link can be included in the first event.
 AND NOT EXISTS (
   SELECT 1 FROM commerce_refund_execution e
   JOIN commerce_refund_approval a ON a.id=e.approval_id
   WHERE e.request_key=r.idempotency_key AND a.payment_id=r.payment_id
     AND (a.status IS DISTINCT FROM 'completed'
       OR a.response->>'refund_id' IS DISTINCT FROM r.id)
 )
), linked AS (
 SELECT payment_collection_id,min(order_id) AS order_id FROM order_payment_collection
 WHERE deleted_at IS NULL GROUP BY payment_collection_id HAVING count(DISTINCT order_id)=1
), eligible AS (
 SELECT m.*,p.payment_session_id,upper(p.currency_code) AS currency,l.order_id,
   m.amount * CASE upper(p.currency_code) WHEN 'EUR' THEN 100 WHEN 'USD' THEN 100 WHEN 'VND' THEN 1 END AS minor
 FROM movements m JOIN payment p ON p.id=m.payment_id
 JOIN linked l USING(payment_collection_id)
 WHERE p.provider_id='pp_payment-simulator_payment-simulator' AND p.deleted_at IS NULL
 AND p.payment_session_id IS NOT NULL
)
INSERT INTO commerce_outbox(business_key,topic,body)
SELECT kind||':'||id,'commerce.payments.v1',
 jsonb_build_object('source','commercex','tenant_id','commerce-demo','event_type',kind,
 'schema_version',1,'event_time',created_at,'aggregate_id',id,'aggregate_version',1,
 'correlation_id',order_id,'payload',jsonb_build_object('order_ref',order_id,
 'attempt_id',payment_session_id,'provider_ref',id,'currency',currency,'amount_minor',minor)
 || coalesce((SELECT jsonb_build_object('approval_id',a.id) FROM commerce_refund_approval a
       WHERE eligible.kind='payment.refunded' AND a.status='completed'
       AND a.response->>'refund_id'=eligible.id AND a.payment_id=eligible.payment_id
       AND a.order_id=eligible.order_id AND a.amount_minor=eligible.minor
       AND upper(a.currency_code)=eligible.currency),'{}'::jsonb))
FROM eligible WHERE minor=trunc(minor) AND minor BETWEEN 1 AND 9007199254740991
ORDER BY created_at,kind,id
ON CONFLICT (business_key) DO NOTHING;
