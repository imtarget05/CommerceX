LOCK TABLE commerce_idempotency IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE IF NOT EXISTS commerce_outbox (
 event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 business_key text UNIQUE NOT NULL,
 topic text NOT NULL CHECK(topic IN ('commerce.orders.v1','commerce.payments.v1')),
 body jsonb NOT NULL,
 attempts integer NOT NULL DEFAULT 0,
 available_at timestamptz NOT NULL DEFAULT now(),
 lease uuid,
 published_at timestamptz
);
CREATE INDEX IF NOT EXISTS commerce_pending ON commerce_outbox(available_at,event_id)
 WHERE published_at IS NULL;

-- Keep the original line set independent of later order edits and outbox loss.
CREATE TABLE IF NOT EXISTS commerce_checkout_snapshot (
 order_id text PRIMARY KEY,
 line_ids text[] NOT NULL CHECK (cardinality(line_ids)>0)
);

-- Run this file as a single transaction. Capture the pre-trigger boundary
-- under a write lock so that recovery cannot replay a historical success.
CREATE TABLE IF NOT EXISTS commerce_checkout_legacy (
 order_id text PRIMARY KEY, recorded_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO commerce_checkout_legacy(order_id)
 SELECT DISTINCT i.response->>'order_id' FROM commerce_idempotency i
 WHERE i.scope LIKE 'cart-complete:%' AND i.status='completed' AND i.response_status=200
   AND i.response->>'order_id' IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM commerce_checkout_snapshot s WHERE s.order_id=i.response->>'order_id')
 ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION commerce_checkout_intent() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  line record;
  original_lines text[];
  factor integer;
  amount numeric;
  emitted integer := 0;
BEGIN
  IF NEW.scope NOT LIKE 'cart-complete:%' OR NEW.status <> 'completed'
     OR NEW.response_status IS DISTINCT FROM 200 THEN RETURN NEW; END IF;
  -- A historical success is not a new checkout. A status-only rewrite
  -- must never generate a new delivery ID for an already consumed line.
  IF TG_OP='UPDATE' AND OLD.status='completed' AND OLD.response_status=200 THEN
    IF OLD.response->>'order_id' IS DISTINCT FROM NEW.response->>'order_id' THEN
      RAISE EXCEPTION 'checkout order identity changed';
    END IF;
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM commerce_checkout_legacy WHERE order_id=NEW.response->>'order_id') THEN
    RAISE EXCEPTION 'legacy checkout intents require review';
  END IF;
  -- Medusa cart completion creates revision 1. Never substitute an edit
  -- during delayed recovery. A missing original revision requires review.
  INSERT INTO commerce_checkout_snapshot(order_id,line_ids)
    SELECT i.order_id,array_agg(i.item_id ORDER BY i.item_id)
    FROM order_item i
    WHERE i.order_id=NEW.response->>'order_id' AND i.version=1
    GROUP BY i.order_id
    ON CONFLICT (order_id) DO NOTHING RETURNING line_ids INTO original_lines;
  IF original_lines IS NULL THEN
    IF EXISTS (SELECT 1 FROM commerce_checkout_snapshot
               WHERE order_id=NEW.response->>'order_id') THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'checkout missing original order revision';
  END IF;
  -- Existing intents without a snapshot predate this projection. Do not mix
  -- old and new event identities, even on a retry with a different key.
  IF EXISTS (SELECT 1 FROM commerce_outbox b
             WHERE b.business_key IN (
               SELECT 'completed:'||(NEW.response->>'order_id')||':'||unnest(original_lines)
             )) THEN
    RAISE EXCEPTION 'legacy checkout intents require review';
  END IF;
  FOR line IN
    SELECT o.id, o.created_at, upper(o.currency_code) AS currency, i.item_id,
           i.quantity, coalesce(i.unit_price,l.unit_price) AS unit_price, i.version, coalesce(nullif(l.variant_sku,''),l.variant_id) AS sku
    FROM "order" o JOIN order_item i ON i.order_id=o.id AND i.version=1
    LEFT JOIN order_line_item l ON l.id=i.item_id
    WHERE o.id=NEW.response->>'order_id' AND i.item_id=ANY(original_lines)
      AND i.deleted_at IS NULL AND l.deleted_at IS NULL
  LOOP
    factor := CASE WHEN line.currency IN ('USD','EUR') THEN 100 WHEN line.currency='VND' THEN 1 END;
    amount := line.unit_price * line.quantity * factor;
    IF factor IS NULL OR line.sku IS NULL OR line.quantity IS NULL OR line.quantity <> trunc(line.quantity)
       OR line.quantity < 1 OR amount IS NULL OR amount <> trunc(amount)
       OR amount NOT BETWEEN 0 AND 9007199254740991 THEN
      RAISE EXCEPTION 'unsupported checkout line for event projection';
    END IF;
    INSERT INTO commerce_outbox(business_key,topic,body)
    VALUES ('completed:'||line.id||':'||line.item_id,'commerce.orders.v1',
      jsonb_build_object('source','commercex','tenant_id','commerce-demo',
       'event_type','order.completed','schema_version',1,'event_time',line.created_at,
       'aggregate_id',line.id,'aggregate_version',line.version,'correlation_id',line.id,
       'payload',jsonb_build_object('order_id',line.id,'line_id',line.item_id,
          'sku_id',line.sku,'quantity',line.quantity,'amount_minor',amount,
          'currency',line.currency,'revision',line.version)));
    emitted := emitted + 1;
  END LOOP;
  IF emitted<>cardinality(original_lines) THEN RAISE EXCEPTION 'checkout missing order lines'; END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER commerce_checkout_outbox AFTER INSERT OR UPDATE OF status
 ON commerce_idempotency FOR EACH ROW EXECUTE FUNCTION commerce_checkout_intent();
