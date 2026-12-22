-- Reverse only lines previously published by this relay. Preserve the original
-- line values even when Medusa advances its order version during cancellation.
WITH cancelled AS (
 SELECT b.body, o.canceled_at,
   greatest(o.version, (b.body->>'aggregate_version')::integer + 1) AS revision
 FROM commerce_outbox b JOIN "order" o ON o.id=b.body->>'aggregate_id'
 WHERE b.topic='commerce.orders.v1' AND b.body->>'event_type'='order.completed'
 AND b.body->>'tenant_id'='commerce-demo' AND b.published_at IS NOT NULL
 AND o.status='canceled' AND o.canceled_at IS NOT NULL AND o.deleted_at IS NULL
)
INSERT INTO commerce_outbox(business_key,topic,body)
SELECT 'cancelled:'||(body->>'aggregate_id')||':'||(body#>>'{payload,line_id}'),
 'commerce.orders.v1',
 body || jsonb_build_object('event_type','order.cancelled','event_time',canceled_at,
 'aggregate_version',revision,'payload',(body->'payload')||jsonb_build_object('revision',revision))
FROM cancelled
ON CONFLICT (business_key) DO NOTHING;
