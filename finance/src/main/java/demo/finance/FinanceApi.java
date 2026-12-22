package demo.finance;

import java.io.IOException;
import java.time.OffsetDateTime;
import java.util.*;
import org.springframework.boot.autoconfigure.condition.ConditionalOnWebApplication;
import org.springframework.http.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

@RestController
@ConditionalOnWebApplication
@RequestMapping("/finance/v1")
class FinanceApi {
    private final Settlement settlement;
    private final JdbcTemplate db;
    FinanceApi(Settlement settlement,JdbcTemplate db) {
        this.settlement=settlement;
        this.db=db;
    }

    @PostMapping(value="/imports",consumes=MediaType.MULTIPART_FORM_DATA_VALUE)
    ResponseEntity<?> ingest(java.security.Principal principal,@RequestParam("source_id") String source,
        @RequestHeader("Idempotency-Key") String request,
        @RequestPart("file") MultipartFile file,@RequestPart("signature") MultipartFile signature) throws IOException {
        if(signature.getSize()!=64) return ResponseEntity.badRequest().build();
        try {
            var result=settlement.ingest(principal.getName(),source,request,file.getBytes(),signature.getBytes());
            return ResponseEntity.accepted().body(Map.of("import_id",result.importId(),"rows",result.rows(),
                "matched",result.matched(),"mismatched",result.rows()-result.matched()));
        } catch(SecurityException e) {
            return ResponseEntity.unprocessableEntity().build();
        } catch(IllegalArgumentException e) {
            return ResponseEntity.badRequest().build();
        } catch(IllegalStateException e) {
            return ResponseEntity.status(e.getMessage().equals("Idempotency conflict")?409:503).build();
        }
    }

    @GetMapping("/cases")
    ResponseEntity<?> cases(@RequestParam(required=false) String status,
        @RequestParam(required=false) String currency,@RequestParam(required=false) OffsetDateTime from,
        @RequestParam(required=false) OffsetDateTime to,@RequestParam(required=false) UUID cursor,
        @RequestParam(defaultValue="25") int limit) {
        if(limit<1 || limit>100 || (from!=null && to!=null && !from.isBefore(to)))
            return ResponseEntity.badRequest().build();
        String sql="""
            SELECT c.id,c.state,c.payment_ref,c.reason,c.diff_minor,c.revision,c.updated_at,
                   c.journal_id,l.currency,l.minor_amount
            FROM reconciliation_case c JOIN settlement_line l USING(import_id,row_no)
            WHERE c.tenant='commerce-demo'
            """;
        var args=new ArrayList<Object>();
        if(status!=null){sql+=" AND c.state=?";args.add(status);}
        if(currency!=null){sql+=" AND l.currency=?";args.add(currency);}
        if(from!=null){sql+=" AND c.updated_at>=?";args.add(from);}
        if(to!=null){sql+=" AND c.updated_at<?";args.add(to);}
        if(cursor!=null){
            sql+=" AND (c.updated_at,c.id)<(SELECT updated_at,id FROM reconciliation_case WHERE tenant='commerce-demo' AND id=?)";
            args.add(cursor);
        }
        args.add(limit+1);
        var rows=db.queryForList(sql+" ORDER BY c.updated_at DESC,c.id DESC LIMIT ?",args.toArray());
        var page=new LinkedHashMap<String,Object>();
        page.put("data",rows.subList(0,Math.min(rows.size(),limit)));
        page.put("next_cursor",rows.size()>limit?rows.get(limit-1).get("id"):null);
        return ResponseEntity.ok(page);
    }

    @GetMapping("/journals/{id}")
    ResponseEntity<?> journal(@PathVariable UUID id) {
        var rows=db.queryForList("""
            SELECT j.source_event AS event_ref,j.currency,l.account_code,l.side,l.minor_amount
            FROM finance_journal j JOIN finance_journal_line l ON l.journal_id=j.id
            WHERE j.tenant='commerce-demo' AND j.id=? ORDER BY l.line_no
            """,id);
        if(rows.isEmpty()) return ResponseEntity.notFound().build();
        var first=rows.get(0);
        return ResponseEntity.ok(Map.of("lines",rows,"currency",first.get("currency"),
            "event_ref",first.get("event_ref"),"debit_total",first.get("minor_amount"),
            "credit_total",rows.get(1).get("minor_amount")));
    }
}
