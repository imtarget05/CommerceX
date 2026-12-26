package demo.finance;

import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.core.*;
import java.time.OffsetDateTime;
import java.util.*;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.listener.*;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

@Component
@ConditionalOnProperty(name="finance.consume", havingValue="true")
public class PaymentListener {
    private final ObjectMapper mapper = new ObjectMapper()
        .enable(JsonParser.Feature.STRICT_DUPLICATE_DETECTION)
        .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);
    private final Journal journal;
    private final JdbcTemplate db;

    public PaymentListener(Journal journal, JdbcTemplate db) {
        this.journal = journal;
        this.db = db;
    }

    @Bean
    static CommonErrorHandler stopOnFailure() {
        // Never let a database failure exhaust the retry count and advance the offset.
        return new CommonContainerStoppingErrorHandler();
    }

    private static String field(JsonNode node, String key) {
        String value = node.path(key).textValue();
        if (value == null || value.isBlank() || value.length()>256) throw new IllegalArgumentException();
        return value;
    }

    private Journal.Movement parse(String value) throws JsonProcessingException {
        if (value == null) throw new IllegalArgumentException("Missing payment envelope");
        JsonNode e = mapper.readTree(value);
        if (e == null) throw new IllegalArgumentException("Empty payment envelope");
        String tenant = field(e,"tenant_id");
        String type = field(e,"event_type");
        String id = field(e,"event_id");
        UUID event = UUID.fromString(id);
        OffsetDateTime.parse(field(e,"event_time"));
        JsonNode p = e.path("payload");
        field(p,"attempt_id");
        String ref = field(p,"provider_ref");
        String currency = field(p,"currency");
        JsonNode amount = p.path("amount_minor");
        if (!event.toString().equals(id) || !tenant.equals("commerce-demo")
            || !field(e,"source").equals("commercex")
            || !e.path("schema_version").equals(mapper.getNodeFactory().numberNode(1))
            || !e.path("aggregate_version").equals(mapper.getNodeFactory().numberNode(1))
            || !field(e,"aggregate_id").equals(ref)
            || !field(e,"correlation_id").equals(field(p,"order_ref"))
            || !Set.of("payment.captured","payment.refunded").contains(type)
            || !Set.of("EUR","USD","VND").contains(currency)
            || !amount.isIntegralNumber() || !amount.canConvertToLong()
            || amount.longValue()<1 || amount.longValue()>9007199254740991L)
            throw new IllegalArgumentException();
        return new Journal.Movement(tenant,event,ref,type,currency,amount.longValue());
    }

    private void reject(ConsumerRecord<String,String> r, String reason) {
        db.update("INSERT INTO finance_reject VALUES(?,?,?,?) ON CONFLICT DO NOTHING",
            r.topic(),r.partition(),r.offset(),reason);
        System.getLogger("finance").log(System.Logger.Level.WARNING,
            "Rejected payment {0}/{1}/{2} {3}",r.topic(),r.partition(),r.offset(),reason);
    }

    @Transactional
    @KafkaListener(topics="${finance.topic:commerce.payments.v1}",groupId="${finance.group:finance-v1}")
    public void accept(ConsumerRecord<String,String> r) {
        Journal.Movement m;
        try {
            m = parse(r.value());
        } catch (JsonProcessingException | IllegalArgumentException | java.time.DateTimeException ex) {
            reject(r,"invalid_envelope");
            return;
        }
        if (db.update("INSERT INTO finance_inbox(event_id,body) VALUES(?,?::jsonb) ON CONFLICT DO NOTHING",
                m.event(),r.value()) == 0) {
            if (!Boolean.TRUE.equals(db.queryForObject(
                "SELECT body=?::jsonb FROM finance_inbox WHERE event_id=?",Boolean.class,r.value(),m.event())))
                reject(r,"payload_conflict");
            return;
        }
        journal.post(m);
        if ("payment.refunded".equals(m.type())) {
            db.update("""
                UPDATE refund_intent f SET state='CONFIRMED',updated_at=now(),dispatch_token=NULL
                FROM finance_inbox i WHERE i.event_id=? AND f.tenant=?
                AND f.core_approval=i.body#>>'{payload,approval_id}'
                AND f.order_ref=i.body#>>'{payload,order_ref}'
                AND f.currency=? AND f.amount_minor=? AND f.state IN ('SUBMITTED','UNKNOWN')
                """,m.event(),m.tenant(),m.currency(),m.minor());
        }
    }
}
