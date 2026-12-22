CREATE TABLE finance_journal (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant text NOT NULL,
 source_event uuid NOT NULL,
 provider_ref text NOT NULL,
 journal_type text NOT NULL CHECK(journal_type IN ('payment.captured','payment.refunded')),
 currency text NOT NULL CHECK(currency IN ('EUR','USD','VND')),
 minor_amount bigint NOT NULL CHECK(minor_amount BETWEEN 1 AND 9007199254740991),
 posting_time timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant,source_event), UNIQUE(tenant,provider_ref,journal_type)
);
-- A single stored amount makes partial posting impossible for these two-leg entries.
CREATE VIEW finance_journal_line AS
SELECT id AS journal_id,tenant,currency,line_no,account_code,minor_amount,
 CASE WHEN (line_no=1)=(journal_type='payment.captured') THEN 'DEBIT' ELSE 'CREDIT' END AS side
FROM finance_journal CROSS JOIN (VALUES (1,'PROCESSOR_CLEARING'),(2,'MERCHANT_PAYABLE')) AS legs(line_no,account_code);
CREATE FUNCTION reject_journal_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'immutable journal'; END $$;
CREATE TRIGGER immutable_journal BEFORE UPDATE OR DELETE OR TRUNCATE ON finance_journal
 FOR EACH STATEMENT EXECUTE FUNCTION reject_journal_change();

CREATE TABLE finance_inbox (
 event_id uuid PRIMARY KEY,
 body jsonb NOT NULL,
 received_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE finance_reject (
 topic text NOT NULL, partition_id integer NOT NULL, position bigint NOT NULL,
 reason text NOT NULL, PRIMARY KEY(topic,partition_id,position)
);

CREATE TABLE settlement_import (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant text NOT NULL, source text NOT NULL,
 digest text NOT NULL, received_at timestamptz NOT NULL DEFAULT now(),
 state text NOT NULL DEFAULT 'PROCESSED', row_count integer NOT NULL CHECK(row_count>0),
 UNIQUE(tenant,source,digest), UNIQUE(tenant,id)
);
CREATE TABLE settlement_request (
 tenant text NOT NULL, request_key text NOT NULL, import_id uuid NOT NULL,
 PRIMARY KEY(tenant,request_key), FOREIGN KEY(tenant,import_id) REFERENCES settlement_import(tenant,id)
);
CREATE TABLE settlement_line (
 import_id uuid REFERENCES settlement_import(id), row_no integer NOT NULL,
 provider_ref text NOT NULL, currency text NOT NULL, minor_amount bigint NOT NULL CHECK(minor_amount>0),
 state text NOT NULL CHECK(state IN ('MATCHED','MISMATCH')),
 PRIMARY KEY(import_id,row_no), UNIQUE(import_id,provider_ref)
);
CREATE TABLE reconciliation_case (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant text NOT NULL,
 import_id uuid NOT NULL, row_no integer NOT NULL, payment_ref text NOT NULL,
 journal_id uuid REFERENCES finance_journal(id), diff_minor bigint, reason text NOT NULL,
 state text NOT NULL, revision integer NOT NULL DEFAULT 1, reviewer text,
 updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(import_id,row_no),
 FOREIGN KEY(import_id,row_no) REFERENCES settlement_line(import_id,row_no),
 FOREIGN KEY(tenant,import_id) REFERENCES settlement_import(tenant,id)
);
CREATE INDEX finance_case_queue ON reconciliation_case(tenant,state,updated_at DESC,id);
ALTER TABLE settlement_import ADD COLUMN importer text NOT NULL;
CREATE TABLE finance_review (
 tenant text NOT NULL, actor text NOT NULL, operation_key text NOT NULL,
 case_id uuid NOT NULL REFERENCES reconciliation_case(id), expected_revision integer NOT NULL,
 decision text NOT NULL, reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant,actor,operation_key), UNIQUE(case_id,expected_revision)
);

CREATE TABLE refund_intent (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant text NOT NULL, order_ref text NOT NULL,
 currency text NOT NULL, amount_minor bigint NOT NULL CHECK(amount_minor>0),
 reason text NOT NULL, requester text NOT NULL, approver text, operation_key text NOT NULL,
 state text NOT NULL DEFAULT 'PROPOSED' CHECK(state IN ('PROPOSED','APPROVED','SUBMITTED','UNKNOWN','CONFIRMED','FAILED')),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(requester<>approver), UNIQUE(tenant,operation_key)
);
CREATE UNIQUE INDEX active_refund ON refund_intent(tenant,order_ref)
 WHERE state IN ('PROPOSED','APPROVED','SUBMITTED','UNKNOWN');
ALTER TABLE refund_intent ADD COLUMN core_approval text UNIQUE;
ALTER TABLE refund_intent ADD COLUMN dispatch_token uuid;
CREATE INDEX finance_unmatched_ref ON reconciliation_case(tenant,payment_ref)
 WHERE state='MISMATCH' AND reason='MISSING' AND journal_id IS NULL;
