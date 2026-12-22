BEGIN;
INSERT INTO settlement_import(tenant,source,digest,row_count,importer)
VALUES ('commerce-demo','plan','fixture',10000,'operator') RETURNING id AS batch \gset
INSERT INTO settlement_line SELECT :'batch',n,'fixture_'||n,'EUR',100,
 CASE WHEN n%10=0 THEN 'MISMATCH' ELSE 'MATCHED' END FROM generate_series(1,10000) n;
INSERT INTO reconciliation_case(tenant,import_id,row_no,payment_ref,reason,state,updated_at)
 SELECT 'commerce-demo',import_id,row_no,provider_ref,'fixture',state,now()-row_no*interval '1 second'
 FROM settlement_line WHERE import_id=:'batch';
ANALYZE reconciliation_case;
ANALYZE settlement_line;
EXPLAIN (ANALYZE,BUFFERS)
 SELECT c.id,c.state,c.payment_ref,c.reason,c.diff_minor,c.revision,c.updated_at,c.journal_id,l.currency,l.minor_amount
 FROM reconciliation_case c JOIN settlement_line l USING(import_id,row_no)
 WHERE c.tenant='commerce-demo' AND c.state='MISMATCH'
 ORDER BY c.updated_at DESC,c.id DESC LIMIT 26;
ROLLBACK;
