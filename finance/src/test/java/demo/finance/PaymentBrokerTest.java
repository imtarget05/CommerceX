package demo.finance;

import static org.awaitility.Awaitility.await;
import static org.junit.jupiter.api.Assertions.*;

import java.time.Duration;
import java.time.OffsetDateTime;
import java.security.KeyPairGenerator;
import java.util.Base64;
import java.util.Map;
import java.util.UUID;
import org.apache.kafka.clients.producer.KafkaProducer;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.serialization.StringSerializer;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.kafka.test.EmbeddedKafkaBroker;
import org.springframework.kafka.test.context.EmbeddedKafka;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

@SpringBootTest(properties={
    "finance.consume=true", "finance.topic=finance-test-payments",
    "finance.group=finance-test-v1",
    "spring.kafka.consumer.key-deserializer=org.apache.kafka.common.serialization.StringDeserializer",
    "spring.kafka.consumer.value-deserializer=org.apache.kafka.common.serialization.StringDeserializer"
})
@EmbeddedKafka(partitions=1, topics="finance-test-payments",
    bootstrapServersProperty="spring.kafka.bootstrap-servers")
class PaymentBrokerTest {
    @DynamicPropertySource
    static void testSecurity(DynamicPropertyRegistry properties) throws Exception {
        var generator=KeyPairGenerator.getInstance("RSA");
        generator.initialize(2048);
        var publicKey=generator.generateKeyPair().getPublic().getEncoded();
        properties.add("finance.jwt-key", () -> Base64.getEncoder().encodeToString(publicKey));
        properties.add("finance.issuer", () -> "https://broker-test.invalid");
    }

    @Autowired EmbeddedKafkaBroker broker;
    @Autowired JdbcTemplate db;

    void send(KafkaProducer<String,String> producer, String key, String body) throws Exception {
        producer.send(new ProducerRecord<>("finance-test-payments",key,body)).get();
    }

    @Test
    void brokerRedeliveryDoesNotDuplicateJournal() throws Exception {
        assertTrue(db.queryForObject("select current_schema()",String.class).matches("finance_test_[a-f0-9]+"));
        String event=UUID.randomUUID().toString();
        String ref="synthetic-ref-"+UUID.randomUUID();
        String order="synthetic-order-"+UUID.randomUUID();
        String valid="""
            {"schema_version":1,"source":"commercex","tenant_id":"commerce-demo",
             "event_type":"payment.captured","event_id":"%s","event_time":"%s",
             "aggregate_version":1,"aggregate_id":"%s","correlation_id":"%s",
             "payload":{"attempt_id":"synthetic-attempt","provider_ref":"%s",
                        "currency":"EUR","amount_minor":1250,"order_ref":"%s"}}
            """.formatted(event,OffsetDateTime.now(),ref,order,ref,order);
        var config=Map.<String,Object>of(
            "bootstrap.servers",broker.getBrokersAsString(),
            "key.serializer",StringSerializer.class,
            "value.serializer",StringSerializer.class,
            "acks","all");
        try(var producer=new KafkaProducer<String,String>(config)) {
            // Kafka tombstones must be quarantined so the consumer can continue.
            send(producer,event,null);
            send(producer,event,valid);
            await().atMost(Duration.ofSeconds(30)).untilAsserted(() -> {
                assertEquals(1,db.queryForObject(
                    "SELECT count(*) FROM finance_journal WHERE provider_ref=?",Integer.class,ref));
                assertEquals(1,db.queryForObject(
                    "SELECT count(*) FROM finance_inbox WHERE event_id=?::uuid",Integer.class,event));
            });
            send(producer,event,valid);
            send(producer,event,valid.replace("1250","1251"));
            send(producer,"invalid", "{}");
            await().atMost(Duration.ofSeconds(30)).untilAsserted(() ->
                assertEquals(1,db.queryForObject(
                    "SELECT count(*) FROM finance_reject WHERE reason='payload_conflict'",Integer.class)));
            await().atMost(Duration.ofSeconds(30)).untilAsserted(() ->
                assertEquals(2,db.queryForObject(
                    "SELECT count(*) FROM finance_reject WHERE reason='invalid_envelope'",Integer.class)));
        }
        assertEquals(1,db.queryForObject(
            "SELECT count(*) FROM finance_journal WHERE provider_ref=? AND minor_amount=1250",Integer.class,ref));
        assertEquals(1,db.queryForObject(
            "SELECT count(*) FROM finance_inbox WHERE event_id=?::uuid",Integer.class,event));
        assertEquals(2,db.queryForObject("""
            SELECT count(*) FROM finance_journal_line l JOIN finance_journal j ON l.journal_id=j.id
            WHERE j.provider_ref=?
            """,Integer.class,ref));
        assertEquals(0L,db.queryForObject("""
            SELECT sum(CASE l.side WHEN 'DEBIT' THEN l.minor_amount ELSE -l.minor_amount END)
            FROM finance_journal_line l JOIN finance_journal j ON l.journal_id=j.id
            WHERE j.provider_ref=?
            """,Long.class,ref));
    }
}
