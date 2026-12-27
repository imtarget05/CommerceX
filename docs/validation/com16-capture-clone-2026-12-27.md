# COM-16 capture-outbox installation on a disposable Medusa clone

On 2026-12-27, `python3 scripts/e2e_capture_outbox_clone.py` backed up the local Medusa PostgreSQL database in memory (1,887,903 bytes), restored a uniquely named disposable database, and applied the actual `event-relay/install.sql` and `event-relay/install-payment-capture.sql` in one installation transaction. The source had 75 capture rows; the restored clone also had 75.

The drill inserted a synthetic duplicate of one existing eligible simulator capture into a transaction on the clone. Before commit, the new capture row and its matching `payment.captured` outbox row were both visible to that transaction. Rollback removed both. The clone was dropped, and the source database's capture count remained unchanged. The command returned `PASS` with `capture_and_outbox_visible_together=true`, `rollback_removed_fixture=true`, and `source_capture_rows_unchanged=true`.

This strengthens compatibility evidence against the actual current Medusa table definitions. The trigger was **not** installed on the source Medusa database, and the drill did not invoke Medusa's capture API, send Kafka messages, test a PSP, or prove multi-host recovery. Capture rows lacking a unique order link still depend on the later reconciliation sweep. Refunds still use that sweep. COM-16 remains partial.
