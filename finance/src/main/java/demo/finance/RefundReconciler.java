package demo.finance;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
@EnableScheduling
public class RefundReconciler {
    private final JdbcTemplate db;
    public RefundReconciler(JdbcTemplate db) { this.db=db; }

    // Repair the inverse arrival order without issuing a new request to Medusa.
    @Scheduled(fixedDelayString="${finance.reconcile-ms:60000}")
    public void reconcile() {
        db.update("""
            UPDATE refund_intent f SET state='CONFIRMED', updated_at=now(),dispatch_token=NULL
            FROM finance_inbox i JOIN finance_journal j ON j.source_event=i.event_id
            WHERE f.state IN ('UNKNOWN','SUBMITTED') AND f.tenant=j.tenant
              AND f.core_approval=i.body#>>'{payload,approval_id}'
              AND f.order_ref=i.body#>>'{payload,order_ref}'
              AND j.journal_type='payment.refunded' AND j.currency=f.currency
              AND j.minor_amount=f.amount_minor
            """);
    }
}
