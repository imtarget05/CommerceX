-- Review only. Repeated keys on one order must not multiply its expected lines.
WITH claims AS (
 SELECT DISTINCT response->>'order_id' AS order_id FROM commerce_idempotency
 WHERE scope LIKE 'cart-complete:%' AND status='completed' AND response_status=200
), expected AS (
 SELECT c.order_id, i.item_id, 'completed:'||c.order_id||':'||i.item_id AS business_key,
        o.created_at, i.deleted_at IS NOT NULL OR l.deleted_at IS NOT NULL AS deleted,
        jsonb_build_object('source','commercex','tenant_id','commerce-demo',
          'event_type','order.completed','schema_version',1,
          'aggregate_id',c.order_id,'aggregate_version',1,'correlation_id',c.order_id,
          'payload',jsonb_build_object('order_id',c.order_id,'line_id',i.item_id,
            'sku_id',coalesce(nullif(l.variant_sku,''),l.variant_id),'quantity',i.quantity,
            'amount_minor',coalesce(i.unit_price,l.unit_price)*i.quantity*
              CASE upper(o.currency_code) WHEN 'VND' THEN 1 WHEN 'EUR' THEN 100 WHEN 'USD' THEN 100 END,
            'currency',upper(o.currency_code),'revision',1)) AS projection
 FROM claims c LEFT JOIN "order" o ON o.id=c.order_id
 LEFT JOIN order_item i ON i.order_id=o.id AND i.version=1
 LEFT JOIN order_line_item l ON l.id=i.item_id
), actual AS (
 SELECT business_key,event_id,body,topic,published_at FROM commerce_outbox
 WHERE business_key LIKE 'completed:%' OR body->>'event_type'='order.completed'
)
SELECT coalesce(e.business_key,a.business_key) AS business_key, a.event_id,
 CASE WHEN e.projection IS NULL THEN 'unexpected'
      WHEN e.item_id IS NULL OR e.deleted OR e.created_at IS NULL
        OR e.projection#>>'{payload,sku_id}' IS NULL
        OR e.projection#>>'{payload,amount_minor}' IS NULL THEN 'unverifiable'
      WHEN a.event_id IS NULL THEN 'missing'
      WHEN a.topic<>'commerce.orders.v1' OR a.body-'event_time' IS DISTINCT FROM e.projection
        OR a.body->>'event_time' IS NULL THEN 'conflict'
      WHEN NOT pg_input_is_valid(a.body->>'event_time','timestamptz') THEN 'conflict'
      WHEN (a.body->>'event_time')::timestamptz IS DISTINCT FROM e.created_at THEN 'conflict'
      WHEN a.published_at IS NULL THEN 'pending' ELSE 'published' END AS outcome
FROM expected e FULL JOIN actual a USING(business_key)
ORDER BY business_key
