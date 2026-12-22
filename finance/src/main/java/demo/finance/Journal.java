package demo.finance;

import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class Journal {
    private final JdbcTemplate db;

    public Journal(JdbcTemplate db) {
        this.db = db;
    }

    public record Movement(String tenant, UUID event, String providerRef, String type,
                           String currency, long minor) {}

    static void lockReference(JdbcTemplate db,String tenant,String ref) {
        db.queryForObject("SELECT pg_advisory_xact_lock(hashtextextended(?,0))",
            (rs,i)->true, tenant+":"+ref);
    }

    @Transactional
    public UUID post(Movement m) {
        if (m.tenant() == null || m.tenant().isBlank() ||
            m.providerRef() == null || m.providerRef().isBlank()) {
            throw new IllegalArgumentException("Missing scope or movement reference");
        }
        lockReference(db,m.tenant(),m.providerRef());
        db.update("""
            INSERT INTO finance_journal(tenant,source_event,provider_ref,journal_type,currency,minor_amount)
            VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING
            """, m.tenant(), m.event(), m.providerRef(), m.type(), m.currency(), m.minor());
        var ids = db.queryForList("""
            SELECT id FROM finance_journal WHERE tenant=? AND source_event=? AND provider_ref=?
            AND journal_type=? AND currency=? AND minor_amount=?
            """, UUID.class, m.tenant(), m.event(), m.providerRef(), m.type(), m.currency(), m.minor());
        if (ids.size() != 1) throw new IllegalStateException("Conflicting movement identity");
        // Keep the original settlement line as the immutable import receipt.
        // Only open missing cases can be revised automatically.
        db.update("""
            UPDATE reconciliation_case c SET journal_id=j.id,revision=c.revision+1,updated_at=now(),
              diff_minor=CASE WHEN l.currency=j.currency THEN l.minor_amount-j.minor_amount END,
              reason=CASE WHEN l.currency<>j.currency THEN 'CURRENCY'
                          WHEN l.minor_amount<>j.minor_amount THEN 'AMOUNT' ELSE 'EXACT' END,
              state=CASE WHEN l.currency=j.currency AND l.minor_amount=j.minor_amount
                         THEN 'MATCHED' ELSE 'MISMATCH' END
            FROM settlement_line l, finance_journal j
            WHERE j.id=? AND c.tenant=j.tenant AND c.payment_ref=j.provider_ref
              AND c.import_id=l.import_id AND c.row_no=l.row_no
              AND c.state='MISMATCH' AND c.reason='MISSING' AND c.journal_id IS NULL
            """,ids.get(0));
        return ids.get(0);
    }
}
