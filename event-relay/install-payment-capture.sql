-- Apply after install.sql on a reviewed Medusa PostgreSQL database.
-- A linked simulator capture and its outbox event commit or roll back together.
-- Captures without a unique order link remain in Medusa's capture ledger and
-- are picked up by reconcile-payments.sql when the link appears later.
CREATE OR REPLACE FUNCTION commerce_capture_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  attempt_id text;
  currency text;
  order_ref text;
  order_count integer;
  factor integer;
  amount_minor numeric;
BEGIN
  IF NEW.deleted_at IS NOT NULL THEN RETURN NEW; END IF;
  SELECT p.payment_session_id,upper(p.currency_code),min(opc.order_id),
         count(DISTINCT opc.order_id)
    INTO attempt_id,currency,order_ref,order_count
    FROM payment p JOIN order_payment_collection opc
      ON opc.payment_collection_id=p.payment_collection_id
       AND opc.deleted_at IS NULL
   WHERE p.id=NEW.payment_id
     AND p.provider_id='pp_payment-simulator_payment-simulator'
     AND p.deleted_at IS NULL
   GROUP BY p.id;
  IF order_count IS DISTINCT FROM 1 OR attempt_id IS NULL THEN RETURN NEW; END IF;
  factor := CASE currency WHEN 'EUR' THEN 100 WHEN 'USD' THEN 100 WHEN 'VND' THEN 1 END;
  amount_minor := NEW.amount * factor;
  IF factor IS NULL OR amount_minor IS NULL OR amount_minor<>trunc(amount_minor)
     OR amount_minor NOT BETWEEN 1 AND 9007199254740991 THEN RETURN NEW; END IF;
  INSERT INTO commerce_outbox(business_key,topic,body)
  VALUES ('payment.captured:'||NEW.id,'commerce.payments.v1',
    jsonb_build_object('source','commercex','tenant_id','commerce-demo',
      'event_type','payment.captured','schema_version',1,
      'event_time',NEW.created_at,'aggregate_id',NEW.id,
      'aggregate_version',1,'correlation_id',order_ref,
      'payload',jsonb_build_object('order_ref',order_ref,
        'attempt_id',attempt_id,'provider_ref',NEW.id,
        'currency',currency,'amount_minor',amount_minor)))
  ON CONFLICT (business_key) DO NOTHING;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER commerce_capture_outbox AFTER INSERT ON capture
  FOR EACH ROW EXECUTE FUNCTION commerce_capture_outbox();
