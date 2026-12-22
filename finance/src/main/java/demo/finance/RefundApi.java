package demo.finance;

import java.security.Principal;
import java.util.*;
import org.springframework.http.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/finance/v1/refund-intents")
public class RefundApi {
    record Proposal(String order_ref,long amount_minor,String currency,String reason) {}
    private final JdbcTemplate db;
    public RefundApi(JdbcTemplate db) { this.db=db; }

    @PostMapping
    @Transactional
    public ResponseEntity<?> propose(Principal user, @RequestHeader("Idempotency-Key") String key,
                                      @RequestBody Proposal p) {
        if (!key.matches("[A-Za-z0-9_-]{1,128}") || p.order_ref()==null ||
            !p.order_ref().matches("order_[A-Za-z0-9_-]{1,120}") || p.currency()==null ||
            !Set.of("USD","EUR","VND").contains(p.currency()) || p.amount_minor()<1 ||
            p.amount_minor()>9007199254740991L || p.reason()==null || p.reason().strip().length()<3 ||
            p.reason().length()>500) return ResponseEntity.badRequest().build();
        // Preflight against observed simulator events only. Medusa rechecks available funds.
        db.update("""
            INSERT INTO refund_intent(tenant,operation_key,requester,order_ref,currency,amount_minor,reason)
            SELECT 'commerce-demo',?,?,?,?,?,?
            WHERE (SELECT sum(CASE WHEN j.journal_type='payment.captured' THEN j.minor_amount ELSE -j.minor_amount END)
                   FROM finance_journal j JOIN finance_inbox i ON j.source_event=i.event_id
                   WHERE j.tenant='commerce-demo' AND i.body#>>'{payload,order_ref}'=? AND j.currency=?)>=?
            ON CONFLICT DO NOTHING
            """,key,user.getName(),p.order_ref(),p.currency(),p.amount_minor(),p.reason(),
            p.order_ref(),p.currency(),p.amount_minor());
        var rows=db.queryForList("""
            SELECT id AS intent_id,state FROM refund_intent WHERE tenant='commerce-demo'
            AND operation_key=? AND requester=? AND order_ref=? AND currency=? AND amount_minor=? AND reason=?
            """,key,user.getName(),p.order_ref(),p.currency(),p.amount_minor(),p.reason());
        return rows.isEmpty()?ResponseEntity.status(409).build():ResponseEntity.accepted().body(rows.get(0));
    }

    @PostMapping("/{id}/approve")
    @Transactional
    public ResponseEntity<?> approve(Principal user,@PathVariable UUID id) {
        var rows=db.queryForList("""
            SELECT requester,approver,state FROM refund_intent WHERE tenant='commerce-demo' AND id=? FOR UPDATE
            """,id);
        if(rows.isEmpty()) return ResponseEntity.notFound().build();
        var row=rows.get(0);
        if(user.getName().equals(row.get("requester"))) return ResponseEntity.status(403).build();
        if("PROPOSED".equals(row.get("state"))) {
            db.update("UPDATE refund_intent SET state='APPROVED',approver=?,updated_at=now() WHERE id=?",user.getName(),id);
        } else if(!user.getName().equals(row.get("approver")) || !"APPROVED".equals(row.get("state"))) {
            return ResponseEntity.status(409).build();
        }
        return ResponseEntity.accepted().body(Map.of("intent_id",id,"state","APPROVED"));
    }
}
