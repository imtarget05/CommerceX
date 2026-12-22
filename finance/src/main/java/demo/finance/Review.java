package demo.finance;

import jakarta.persistence.*;
import java.security.Principal;
import java.time.Instant;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.http.HttpStatus;

@Entity
@Table(name="reconciliation_case")
class CaseRecord {
    @Id UUID id;
    @Version int revision;
    String tenant;
    UUID importId;
    String state;
    String reviewer;
    Instant updatedAt;
}

@RestController
public class Review {
    enum Decision { RESOLVED, ESCALATED }
    record Request(int expected_revision, Decision decision, String reason, String operation_key) {}
    record Receipt(UUID id, int revision, Decision state) {}

    @PersistenceContext EntityManager em;
    private final JdbcTemplate db;
    public Review(JdbcTemplate db) { this.db=db; }

    @ExceptionHandler(ResponseStatusException.class)
    org.springframework.http.ResponseEntity<Void> failure(ResponseStatusException error) {
        return org.springframework.http.ResponseEntity.status(error.getStatusCode()).build();
    }

    @PostMapping("/finance/v1/cases/{id}/review")
    @Transactional
    public Receipt decide(@PathVariable UUID id, @RequestBody Request req, Principal principal) {
        String actor=principal.getName();
        if (req.expected_revision()<1 || req.decision()==null || req.reason()==null ||
            req.reason().isBlank() || req.reason().length()>500 || req.operation_key()==null ||
            !req.operation_key().matches("[A-Za-z0-9_-]{1,128}"))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        var c=em.find(CaseRecord.class,id);
        if (c==null || !"commerce-demo".equals(c.tenant))
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        String importer=db.queryForObject("SELECT importer FROM settlement_import WHERE tenant=? AND id=?",
            String.class,c.tenant,c.importId);
        if (actor.equals(importer)) throw new ResponseStatusException(HttpStatus.FORBIDDEN);
        int created=db.update("""
            INSERT INTO finance_review(tenant,actor,operation_key,case_id,expected_revision,decision,reason)
            VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING
            """,c.tenant,actor,req.operation_key(),id,req.expected_revision(),req.decision().name(),req.reason());
        if (created==0) {
            var replay=db.queryForList("""
                SELECT 1 FROM finance_review WHERE tenant=? AND actor=? AND operation_key=? AND case_id=?
                AND expected_revision=? AND decision=? AND reason=?
                """,c.tenant,actor,req.operation_key(),id,req.expected_revision(),req.decision().name(),req.reason());
            if (replay.isEmpty()) throw new ResponseStatusException(HttpStatus.CONFLICT);
            return new Receipt(id,req.expected_revision()+1,req.decision());
        }
        if (c.revision!=req.expected_revision() || !"MISMATCH".equals(c.state))
            throw new ResponseStatusException(HttpStatus.CONFLICT);
        c.reviewer=actor;
        c.updatedAt=Instant.now();
        c.state=req.decision().name();
        try { em.flush(); }
        catch (OptimisticLockException e) { throw new ResponseStatusException(HttpStatus.CONFLICT); }
        return new Receipt(id,c.revision,req.decision());
    }
}
