-- Apply after install.sql and the CommerceX refund-approval migration.
-- Medusa persists the refund before the approval is finalized. Project the
-- event in the approval-completion transaction, including its approval ID.
CREATE OR REPLACE FUNCTION commerce_refund_approval_outbox() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  movement record;
  attempt_id text;
  currency text;
  order_ref text;
  order_count integer;
  factor integer;
  amount_minor numeric;
BEGIN
  IF NEW.status IS DISTINCT FROM 'completed' OR NEW.response->>'refund_id' IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT r.id,r.payment_id,r.amount,r.created_at INTO movement
  FROM refund r JOIN commerce_refund_execution e
    ON e.approval_id=NEW.id AND e.request_key=r.idempotency_key
   AND e.status='completed' AND e.response->>'refund_id'=r.id
  WHERE r.id=NEW.response->>'refund_id' AND r.payment_id=NEW.payment_id
    AND r.status='succeeded' AND r.deleted_at IS NULL;
  IF NOT FOUND THEN RETURN NEW; END IF;
  SELECT p.payment_session_id,upper(p.currency_code),min(opc.order_id),
         count(DISTINCT opc.order_id)
    INTO attempt_id,currency,order_ref,order_count
  FROM payment p JOIN order_payment_collection opc
    ON opc.payment_collection_id=p.payment_collection_id AND opc.deleted_at IS NULL
  WHERE p.id=movement.payment_id
    AND p.provider_id='pp_payment-simulator_payment-simulator'
    AND p.deleted_at IS NULL
  GROUP BY p.id;
  IF order_count IS DISTINCT FROM 1 OR attempt_id IS NULL
     OR order_ref IS DISTINCT FROM NEW.order_id
     OR currency IS DISTINCT FROM upper(NEW.currency_code) THEN RETURN NEW; END IF;
  factor := CASE currency WHEN 'EUR' THEN 100 WHEN 'USD' THEN 100 WHEN 'VND' THEN 1 END;
  amount_minor := movement.amount * factor;
  IF factor IS NULL OR amount_minor IS NULL OR amount_minor<>trunc(amount_minor)
     OR amount_minor NOT BETWEEN 1 AND 9007199254740991
     OR amount_minor IS DISTINCT FROM NEW.amount_minor THEN RETURN NEW; END IF;
  INSERT INTO commerce_outbox(business_key,topic,body)
  VALUES ('payment.refunded:'||movement.id,'commerce.payments.v1',
    jsonb_build_object('source','commercex','tenant_id','commerce-demo',
      'event_type','payment.refunded','schema_version',1,
      'event_time',movement.created_at,'aggregate_id',movement.id,
      'aggregate_version',1,'correlation_id',order_ref,
      'payload',jsonb_build_object('order_ref',order_ref,
        'attempt_id',attempt_id,'provider_ref',movement.id,
        'currency',currency,'amount_minor',amount_minor,'approval_id',NEW.id)))
  ON CONFLICT (business_key) DO NOTHING;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER commerce_refund_approval_outbox
AFTER UPDATE OF status,response ON commerce_refund_approval
FOR EACH ROW EXECUTE FUNCTION commerce_refund_approval_outbox();
