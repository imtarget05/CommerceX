package demo.finance;

import com.fasterxml.jackson.databind.*;
import java.io.IOException;
import java.net.URI;
import java.net.http.*;
import java.time.Duration;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;

@Service
public class RefundDispatch {
    private final JdbcTemplate db;
    private final ObjectMapper json = new ObjectMapper();
    private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();
    public RefundDispatch(JdbcTemplate db) { this.db=db; }

    // The claim must commit before crossing the HTTP boundary. Losing the response
    // leaves UNKNOWN; a later explicit refresh uses the same Medusa operation key.
    @Transactional(propagation=Propagation.NEVER)
    public String submit(UUID intent, String requesterJwt) {
        return exchange(intent,requesterJwt,client::send);
    }

    interface Transport {
        HttpResponse<String> send(HttpRequest request,HttpResponse.BodyHandler<String> handler)
            throws IOException,InterruptedException;
    }

    String exchange(UUID intent,String jwt,Transport transport) {
        return exchange(intent,jwt,transport,false);
    }

    @org.springframework.scheduling.annotation.Scheduled(fixedDelayString="${finance.lookup-ms:30000}")
    public void lookupUnknown() {
        String token=System.getenv("FINANCE_LOOKUP_TOKEN");
        if(token==null || token.isBlank()) return;
        var ids=db.queryForList("""
            SELECT id FROM refund_intent WHERE tenant='commerce-demo' AND state='UNKNOWN'
            AND updated_at<now()-interval '2 seconds'
            AND (dispatch_token IS NULL OR updated_at<now()-interval '60 seconds')
            ORDER BY updated_at LIMIT 10
            """,UUID.class);
        for(UUID id:ids) exchange(id,token,client::send,true);
    }

    private String exchange(UUID intent,String jwt,Transport transport,boolean lookup) {
        if(jwt==null || jwt.isBlank()) throw new IllegalArgumentException("Missing simulator requester");
        UUID lease=UUID.randomUUID();
        var rows=db.queryForList("""
            UPDATE refund_intent SET state='UNKNOWN',dispatch_token=?,updated_at=now()
            WHERE id=? AND tenant='commerce-demo' AND approver IS NOT NULL
            AND state IN ('APPROVED','UNKNOWN','SUBMITTED') AND (NOT ? OR state='UNKNOWN')
            AND (dispatch_token IS NULL OR updated_at<now()-interval '60 seconds')
            RETURNING order_ref,amount_minor,reason,currency,core_approval
            """,lease,intent,lookup);
        if(rows.isEmpty() && lookup) return "SKIPPED";
        if(rows.isEmpty()) throw new IllegalStateException("Intent unavailable");
        var row=rows.get(0);
        String next="UNKNOWN", core=null;
        try {
            var body=Map.of("order_id",row.get("order_ref"),"amount_minor",row.get("amount_minor"),"reason",row.get("reason"));
            var builder=HttpRequest.newBuilder(URI.create("http://127.0.0.1:9001/admin/refund-approvals"))
                .timeout(Duration.ofSeconds(8)).header("Authorization","Bearer "+jwt)
                .header("Content-Type","application/json").header("Idempotency-Key","finance-"+intent);
            var request=lookup ? builder.GET().build() : builder.POST(HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body))).build();
            var response=transport.send(request,HttpResponse.BodyHandlers.ofString());
            if(response.statusCode()==200 || response.statusCode()==201) {
                var data=json.readTree(response.body());
                var a=data.path("approval");
                String id=a.path("id").asText();
                if("local_simulator_only".equals(data.path("payment_mode").asText())
                    && id.matches("refund_[a-f0-9]{32}")
                    && (row.get("core_approval")==null || id.equals(row.get("core_approval")))
                    && row.get("order_ref").equals(a.path("order_id").asText())
                    && row.get("amount_minor").toString().equals(a.path("amount_minor").asText())
                    && row.get("currency").toString().equalsIgnoreCase(a.path("currency_code").asText())
                    && row.get("reason").toString().trim().equals(a.path("reason").asText())) {
                    core=id;
                    next=switch(a.path("status").asText()) {
                        case "pending","approved","executing" -> "SUBMITTED";
                        case "completed" -> "SUBMITTED";
                        default -> "UNKNOWN";
                    };
                }
            }
        } catch(InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch(IOException e) {
            // Do not infer a failed refund from a lost acknowledgement.
        }
        if(db.update("""
            UPDATE refund_intent SET state=?,core_approval=coalesce(?,core_approval),
              dispatch_token=NULL,updated_at=now() WHERE id=? AND dispatch_token=?
            """,next,core,intent,lease)!=1) throw new IllegalStateException("Lost dispatch lease");
        return next;
    }
}
