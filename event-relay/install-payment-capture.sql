-- Apply after install.sql on a reviewed Medusa PostgreSQL database.
-- Medusa can insert capture before creating order_payment_collection. Project
-- on either boundary, atomically with the transaction that makes the movement
-- fully linked. The reconciliation sweep remains a backstop for older rows.
CREATE OR REPLACE FUNCTION commerce_project_capture(capture_key text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  movement record;
  attempt_id text;
  currency text;
  order_ref text;
  order_count integer;
  factor integer;
  amount_minor numeric;
BEGIN
  SELECT id,payment_id,amount,created_at INTO movement
    FROM capture WHERE id=capture_key AND deleted_at IS NULL;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT p.payment_session_id,upper(p.currency_code),min(opc.order_id),
         count(DISTINCT opc.order_id)
    INTO attempt_id,currency,order_ref,order_count
    FROM payment p JOIN order_payment_collection opc
      ON opc.payment_collection_id=p.payment_collection_id
       AND opc.deleted_at IS NULL
   WHERE p.id=movement.payment_id
     AND p.provider_id='pp_payment-simulator_payment-simulator'
     AND p.deleted_at IS NULL
   GROUP BY p.id;
  IF order_count IS DISTINCT FROM 1 OR attempt_id IS NULL THEN RETURN; END IF;
  factor := CASE currency WHEN 'EUR' THEN 100 WHEN 'USD' THEN 100 WHEN 'VND' THEN 1 END;
  amount_minor := movement.amount * factor;
  IF factor IS NULL OR amount_minor IS NULL OR amount_minor<>trunc(amount_minor)
     OR amount_minor NOT BETWEEN 1 AND 9007199254740991 THEN RETURN; END IF;
  INSERT INTO commerce_outbox(business_key,topic,body)
  VALUES ('payment.captured:'||movement.id,'commerce.payments.v1',
    jsonb_build_object('source','commercex','tenant_id','commerce-demo',
      'event_type','payment.captured','schema_version',1,
      'event_time',movement.created_at,'aggregate_id',movement.id,
      'aggregate_version',1,'correlation_id',order_ref,
      'payload',jsonb_build_object('order_ref',order_ref,
        'attempt_id',attempt_id,'provider_ref',movement.id,
        'currency',currency,'amount_minor',amount_minor)))
  ON CONFLICT (business_key) DO NOTHING;
END $$;
CREATE OR REPLACE FUNCTION commerce_capture_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM commerce_project_capture(NEW.id);
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER commerce_capture_outbox AFTER INSERT ON capture
  FOR EACH ROW EXECUTE FUNCTION commerce_capture_outbox();

CREATE OR REPLACE FUNCTION commerce_capture_link_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  movement record;
BEGIN
  IF NEW.deleted_at IS NOT NULL OR NEW.order_id IS NULL THEN RETURN NEW; END IF;
  FOR movement IN
    SELECT c.id FROM payment p JOIN capture c ON c.payment_id=p.id
    WHERE p.payment_collection_id=NEW.payment_collection_id
      AND p.provider_id='pp_payment-simulator_payment-simulator'
      AND p.deleted_at IS NULL AND c.deleted_at IS NULL
  LOOP
    PERFORM commerce_project_capture(movement.id);
  END LOOP;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER commerce_capture_link_outbox
  AFTER INSERT OR UPDATE OF order_id,deleted_at,payment_collection_id
  ON order_payment_collection FOR EACH ROW
  EXECUTE FUNCTION commerce_capture_link_outbox();
