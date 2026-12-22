package demo.finance;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import static org.junit.jupiter.api.Assertions.*;
import static org.awaitility.Awaitility.await;
import java.time.Duration;
import java.security.*;
import java.util.Base64;
import java.nio.charset.StandardCharsets;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.http.*;
import org.springframework.util.LinkedMultiValueMap;
import com.nimbusds.jose.*;
import com.nimbusds.jose.crypto.RSASSASigner;
import com.nimbusds.jwt.*;
import java.util.Map;

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.RANDOM_PORT,
    properties={"spring.main.web-application-type=servlet","finance.reconcile-ms=500","finance.lookup-ms=500"})
@EnabledIfEnvironmentVariable(named="FINANCE_CONSUME", matches="true")
class DeliveryTest {
    @Autowired JdbcTemplate db;

    @Autowired Settlement settlement;
    @Autowired RefundDispatch dispatch;
    static KeyPair signing, auth;
    @Autowired TestRestTemplate http;

    String token(String scope,String tenant) throws Exception {
        return token(scope,tenant,"operator");
    }

    String token(String scope,String tenant,String subject) throws Exception {
        var claims=new JWTClaimsSet.Builder().issuer("https://fixture.invalid").subject(subject)
            .audience("commerce-finance").claim("tenant_id",tenant).claim("scope",scope)
            .expirationTime(new java.util.Date(System.currentTimeMillis()+120000)).build();
        var jwt=new SignedJWT(new JWSHeader(JWSAlgorithm.RS256),claims);
        jwt.sign(new RSASSASigner(auth.getPrivate()));
        return jwt.serialize();
    }

    ResponseEntity<Map> get(String path,String bearer) {
        var headers=new HttpHeaders();
        headers.setBearerAuth(bearer);
        return http.exchange("/finance/v1/"+path,HttpMethod.GET,new HttpEntity<>(headers),Map.class);
    }

    ResponseEntity<Map> upload(String bearer,byte[] data,byte[] signature) {
        var body=new LinkedMultiValueMap<String,Object>();
        body.add("source_id","simulator");
        body.add("file",new ByteArrayResource(data){public String getFilename(){return "fixture.csv";}});
        body.add("signature",new ByteArrayResource(signature){public String getFilename(){return "fixture.sig";}});
        var headers=new HttpHeaders();
        headers.setContentType(MediaType.MULTIPART_FORM_DATA);
        headers.setBearerAuth(bearer);
        headers.set("Idempotency-Key","a");
        return http.postForEntity("/finance/v1/imports",new HttpEntity<>(body,headers),Map.class);
    }

    @DynamicPropertySource
    static void keys(DynamicPropertyRegistry registry) throws Exception {
        auth=KeyPairGenerator.getInstance("RSA").generateKeyPair();
        registry.add("finance.jwt-key",()->Base64.getEncoder().encodeToString(auth.getPublic().getEncoded()));
        registry.add("finance.issuer",()->"https://fixture.invalid");
        signing = KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
        registry.add("finance.verification-key", () ->
            Base64.getEncoder().encodeToString(signing.getPublic().getEncoded()));
    }

    byte[] sign(byte[] data) throws Exception {
        var sig = Signature.getInstance("Ed25519");
        sig.initSign(signing.getPrivate());
        sig.update("commerce-demo\nsimulator\n".getBytes(StandardCharsets.UTF_8));
        sig.update(data);
        return sig.sign();
    }

    @Test void delivery() throws Exception {
        int expected = Integer.parseInt(System.getenv("EXPECTED_PAYMENTS"));
        await().atMost(Duration.ofSeconds(40)).until(() ->
            db.queryForObject("select count(*) from finance_reject",Integer.class)==2);
        assertEquals(1,db.queryForObject("select count(*) from finance_reject where reason='payload_conflict'",Integer.class));
        assertEquals(1,db.queryForObject("select count(*) from finance_reject where reason='invalid_envelope'",Integer.class));
        assertEquals(expected,db.queryForObject("select count(*) from finance_inbox",Integer.class));
        assertEquals(expected,db.queryForObject("select count(*) from finance_journal",Integer.class));
        assertEquals(expected,db.queryForObject("""
            select count(*) from finance_inbox i join finance_journal j on j.source_event=i.event_id
            where j.currency=i.body#>>'{payload,currency}' and j.minor_amount=(i.body#>>'{payload,amount_minor}')::bigint
            and j.provider_ref=i.body#>>'{payload,provider_ref}' and j.journal_type=i.body->>'event_type'
            """,Integer.class));
        var refs = db.queryForList("""
            SELECT provider_ref,minor_amount FROM finance_journal WHERE currency='EUR' ORDER BY provider_ref LIMIT 3
            """);
        String text = "provider_ref,currency,minor_amount\n"
            +refs.get(0).get("provider_ref")+",EUR,"+refs.get(0).get("minor_amount")+"\n"
            +refs.get(1).get("provider_ref")+",EUR,"+((Long)refs.get(1).get("minor_amount")+17)+"\n"
            +refs.get(2).get("provider_ref")+",USD,200\nmissing_ref,EUR,100\n";
        byte[] data = text.getBytes(StandardCharsets.US_ASCII);
        byte[] signature = sign(data);
        assertThrows(SecurityException.class,()->settlement.ingest("operator","foreign","a",data,signature));
        byte[] malformed = (text+"malformed\n").getBytes(StandardCharsets.US_ASCII);
        assertThrows(IllegalArgumentException.class,()->settlement.ingest("operator","simulator","a",malformed,sign(malformed)));
        assertEquals(0,db.queryForObject("select count(*) from reconciliation_case",Integer.class));
        String reader=token("finance:read","commerce-demo");
        String importer=token("finance:import","commerce-demo");
        assertEquals(401,get("cases","invalid").getStatusCode().value());
        assertEquals(401,get("cases",token("finance:read","other")).getStatusCode().value());
        assertEquals(403,get("cases",importer).getStatusCode().value());
        assertEquals(403,upload(reader,data,signature).getStatusCode().value());
        assertEquals(422,upload(importer,data,sign(malformed)).getStatusCode().value());
        var initial=upload(importer,data,signature);
        assertEquals(202,initial.getStatusCode().value());
        assertEquals(3,initial.getBody().get("mismatched"));
        assertEquals(initial.getBody(),upload(importer,data,signature).getBody());
        var page=get("cases?status=MISMATCH&currency=EUR&limit=1",reader).getBody();
        assertNotNull(page.get("next_cursor"));
        var next=get("cases?status=MISMATCH&currency=EUR&limit=1&cursor="+page.get("next_cursor"),reader).getBody();
        assertNull(next.get("next_cursor"));
        assertEquals(1,((java.util.List<?>)next.get("data")).size());
        assertNotEquals(page.get("data"),next.get("data"));
        var posting=get("journals/"+db.queryForObject("select id from finance_journal limit 1",String.class),reader);
        assertEquals(200,posting.getStatusCode().value());
        assertEquals(posting.getBody().get("debit_total"),posting.getBody().get("credit_total"));
        var result = settlement.ingest("operator","simulator","a",data,signature);
        assertEquals(4,result.rows());
        assertEquals(1,result.matched());
        assertEquals(result,settlement.ingest("operator","simulator","a",data,signature));
        assertEquals(result,settlement.ingest("operator","simulator","b",data,signature));
        byte[] changed = text.replace("missing_ref","another").getBytes(StandardCharsets.US_ASCII);
        assertThrows(IllegalStateException.class,()->settlement.ingest("operator","simulator","b",changed,sign(changed)));
        assertEquals(1,db.queryForObject("select count(*) from settlement_import",Integer.class));
        assertEquals(java.util.List.of("EXACT","AMOUNT","CURRENCY","MISSING"),
            db.queryForList("select reason from reconciliation_case order by row_no",String.class));
        assertEquals(17L,db.queryForObject("select diff_minor from reconciliation_case where row_no=2",Long.class));
        assertEquals(2,db.queryForObject("select count(*) from reconciliation_case where diff_minor is null",Integer.class));
    
        raceReviews(reader);
        rollbackReview();
        refundProposal(reader);
        lateMovement();
        assertEquals(result,settlement.ingest("operator","simulator","a",data,signature));
    }

    int review(String id,String jwt,String reason) {
        var headers=new HttpHeaders();
        headers.setBearerAuth(jwt);
        var body=Map.of("expected_revision",1,"decision","RESOLVED","reason",reason,"operation_key","review1");
        return http.postForEntity("/finance/v1/cases/"+id+"/review",new HttpEntity<>(body,headers),String.class)
            .getStatusCode().value();
    }

    void raceReviews(String reader) throws Exception {
        String id=db.queryForObject("select id from reconciliation_case where reason='AMOUNT'",String.class);
        assertEquals(403,review(id,reader,"checked"));
        assertEquals(403,review(id,token("finance:review","commerce-demo"),"checked"));
        var start=new java.util.concurrent.CyclicBarrier(20);
        var pool=java.util.concurrent.Executors.newFixedThreadPool(20);
        var jobs=new java.util.ArrayList<java.util.concurrent.Future<Integer>>();
        try {
            for(int i=0;i<20;i++) {
                String bearer=token("finance:review","commerce-demo","reviewer"+i);
                jobs.add(pool.submit(()->{
                    start.await(15,java.util.concurrent.TimeUnit.SECONDS);
                    return review(id,bearer,"checked");
                }));
            }
            int successes=0;
            for(var job:jobs) {
                int status=job.get(30,java.util.concurrent.TimeUnit.SECONDS);
                if(status==200) successes++;
                else assertEquals(409,status);
            }
            assertEquals(1,successes);
        } finally { pool.shutdownNow(); }
        var winner=db.queryForObject("select reviewer from reconciliation_case where revision=2 and state='RESOLVED'",String.class);
        var bearer=token("finance:review","commerce-demo",winner);
        assertEquals(200,review(id,bearer,"checked"));
        assertEquals(409,review(id,bearer,"changed"));
        assertEquals(1,db.queryForObject("select count(*) from finance_review",Integer.class));
        System.out.println("PASS 20 reviewers, 1 winner, 19 conflicts, replay and self-review denial");
    }

    void rollbackReview() throws Exception {
        assertTrue(db.queryForObject("select current_schema()",String.class).matches("finance_test_[a-f0-9]+"));
        String id=db.queryForObject("select id from reconciliation_case where reason='CURRENCY'",String.class);
        String jwt=token("finance:review","commerce-demo","rollback-reviewer");
        // Sequence increments survive rollback and prove the fault was reached after the receipt insert.
        db.execute("CREATE SEQUENCE review_fault_seen");
        db.execute("""
            CREATE FUNCTION suppress_review() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
              IF NOT EXISTS (SELECT 1 FROM finance_review WHERE case_id=OLD.id AND actor=NEW.reviewer) THEN
                RAISE EXCEPTION 'missing receipt before JPA update';
              END IF;
              PERFORM nextval('review_fault_seen');
              RETURN NULL;
            END $$;
            """);
        db.execute("CREATE TRIGGER review_fault BEFORE UPDATE ON reconciliation_case FOR EACH ROW EXECUTE FUNCTION suppress_review()");
        try {
            assertEquals(409,review(id,jwt,"checked"));
            assertTrue(db.queryForObject("select is_called from review_fault_seen",Boolean.class));
            assertEquals(0,db.queryForObject("select count(*) from finance_review where case_id=?::uuid",Integer.class,id));
            assertEquals(1,db.queryForObject("""
                select count(*) from reconciliation_case where id=?::uuid and revision=1
                and reviewer is null and state='MISMATCH'
                """,Integer.class,id));
        } finally {
            db.execute("DROP TRIGGER review_fault ON reconciliation_case");
        }
        assertEquals(200,review(id,jwt,"checked"));
        assertEquals(1,db.queryForObject("""
            select count(*) from reconciliation_case c join finance_review r on r.case_id=c.id
            where c.id=?::uuid and c.revision=2 and c.reviewer=r.actor and c.state='RESOLVED'
            """,Integer.class,id));
        System.out.println("PASS JPA stale update after receipt, rollback and same-key retry");
    }

    ResponseEntity<Map> refund(String path,String bearer,String key,Object body) {
        var headers=new HttpHeaders();
        headers.setBearerAuth(bearer);
        headers.set("Idempotency-Key",key);
        return http.postForEntity("/finance/v1/refund-intents"+path,new HttpEntity<>(body,headers),Map.class);
    }

    void refundProposal(String reader) throws Exception {
        String order=db.queryForObject("""
            SELECT body#>>'{payload,order_ref}' FROM finance_inbox
            WHERE body#>>'{payload,currency}'='EUR' GROUP BY 1
            HAVING sum((body#>>'{payload,amount_minor}')::bigint *
                CASE body->>'event_type' WHEN 'payment.captured' THEN 1 ELSE -1 END)>1 LIMIT 1
            """,String.class);
        String coreJwt=System.getenv("CORE_TEST_TOKEN");
        if(coreJwt!=null) order=System.getenv("CORE_TEST_ORDER");
        var body=new RefundApi.Proposal(order,1,"EUR",coreJwt==null?"fixture":System.getenv("CORE_TEST_REASON"));
        String maker=token("finance:refund finance:approve","commerce-demo","requester");
        String checker=token("finance:approve","commerce-demo","checker");
        assertEquals(403,refund("",reader,"key1",body).getStatusCode().value());
        var proposal=refund("",maker,"key1",body);
        assertEquals(202,proposal.getStatusCode().value());
        assertEquals("PROPOSED",proposal.getBody().get("state"));
        assertEquals(proposal.getBody(),refund("",maker,"key1",body).getBody());
        assertEquals(409,refund("",maker,"key1",new RefundApi.Proposal(order,2,"EUR","fixture")).getStatusCode().value());
        assertEquals(409,refund("",maker,"key2",body).getStatusCode().value());
        String path="/"+proposal.getBody().get("intent_id")+"/approve";
        assertEquals(403,refund(path,maker,"key1",null).getStatusCode().value());
        assertEquals(202,refund(path,checker,"key1",null).getStatusCode().value());
        assertEquals(202,refund(path,checker,"key1",null).getStatusCode().value());
        assertEquals(1,db.queryForObject("select count(*) from refund_intent where state='APPROVED' and approver='checker'",Integer.class));
        if(coreJwt!=null) {
            var id=java.util.UUID.fromString(proposal.getBody().get("intent_id").toString());
            assertEquals("UNKNOWN",dispatch.exchange(id,coreJwt,(request,handler)->{
                var response=java.net.http.HttpClient.newHttpClient().send(request,handler);
                assertEquals(201,response.statusCode());
                throw new java.io.IOException("lost response");
            }));
            assertEquals("UNKNOWN",db.queryForObject("SELECT state FROM refund_intent WHERE id=?",String.class,id));
            await().atMost(Duration.ofSeconds(12)).until(() -> "SUBMITTED".equals(
                db.queryForObject("SELECT state FROM refund_intent WHERE id=?",String.class,id)));
            System.out.println("PASS scheduled GET recovered UNKNOWN without resubmission");
            assertEquals("SUBMITTED",dispatch.submit(id,coreJwt));
            assertNotNull(db.queryForObject("SELECT core_approval FROM refund_intent WHERE id=?",String.class,id));
            if ("1".equals(System.getenv("EXECUTE_SIMULATOR"))) {
                var process=new ProcessBuilder("node","--env-file=app/apps/backend/.env","event-relay/execute-fixture.js")
                    .directory(new java.io.File("..")).inheritIO().start();
                assertEquals(0,process.waitFor());
                await().atMost(Duration.ofSeconds(20)).until(() -> "CONFIRMED".equals(
                    db.queryForObject("SELECT state FROM refund_intent WHERE id=?",String.class,id)));
                assertEquals(1,db.queryForObject("""
                    SELECT count(*) FROM finance_journal j JOIN finance_inbox i ON i.event_id=j.source_event
                    JOIN refund_intent f ON f.core_approval=i.body#>>'{payload,approval_id}'
                    WHERE f.id=? AND j.journal_type='payment.refunded' AND j.minor_amount=1
                    """,Integer.class,id));
                // Simulate restoration of an older intent snapshot while the event remains durable.
                db.update("UPDATE refund_intent SET state='UNKNOWN',amount_minor=2 WHERE id=?",id);
                Thread.sleep(1200);
                assertEquals("UNKNOWN",db.queryForObject("select state from refund_intent where id=?",String.class,id));
                db.update("UPDATE refund_intent SET amount_minor=1 WHERE id=?",id);
                await().atMost(Duration.ofSeconds(5)).until(() -> "CONFIRMED".equals(
                    db.queryForObject("SELECT state FROM refund_intent WHERE id=?",String.class,id)));
                System.out.println("PASS scheduled recovery from durable journal, amount mismatch ignored");
                System.out.println("PASS Kafka confirmation linked to a single refund journal");
            }
            System.out.println("PASS lost 201, durable UNKNOWN, core status replay");
        }
        System.out.println("PASS refund proposal, key conflict, single active intent and separate approval");
    }

    @Autowired PaymentListener listener;

    void lateMovement() {
        assertTrue(db.queryForObject("select current_schema()",String.class).matches("finance_test_[a-f0-9]+"));
        var event=java.util.UUID.randomUUID();
        String body="""
            {"event_id":"%s","source":"commercex","tenant_id":"commerce-demo","schema_version":1,
            "aggregate_version":1,"aggregate_id":"missing_ref","event_type":"payment.captured",
            "event_time":"2026-12-22T00:00:00Z","correlation_id":"order_late",
            "payload":{"order_ref":"order_late","attempt_id":"try1","provider_ref":"missing_ref",
            "currency":"EUR","amount_minor":100}}
            """.formatted(event);
        var record=new org.apache.kafka.clients.consumer.ConsumerRecord<String,String>("fixture",0,0L,null,body);
        db.execute("CREATE SEQUENCE late_fault_seen");
        db.execute("""
            CREATE FUNCTION fail_late_case() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
              IF EXISTS (SELECT 1 FROM finance_journal WHERE id=NEW.journal_id) THEN
                PERFORM nextval('late_fault_seen');
                RAISE EXCEPTION 'injected case failure after posting';
              END IF;
              RETURN NEW;
            END $$;
            """);
        db.execute("CREATE TRIGGER late_fault BEFORE UPDATE ON reconciliation_case FOR EACH ROW EXECUTE FUNCTION fail_late_case()");
        try {
            assertThrows(org.springframework.dao.DataAccessException.class,()->listener.accept(record));
            assertTrue(db.queryForObject("select is_called from late_fault_seen",Boolean.class));
            assertEquals(0,db.queryForObject("select count(*) from finance_inbox where event_id=?",Integer.class,event));
            assertEquals(0,db.queryForObject("select count(*) from finance_journal where source_event=?",Integer.class,event));
            assertEquals(1,db.queryForObject("select count(*) from reconciliation_case where reason='MISSING' and revision=1 and journal_id is null",Integer.class));
        } finally {
            db.execute("DROP TRIGGER late_fault ON reconciliation_case");
        }
        listener.accept(record);
        listener.accept(record);
        assertEquals(1,db.queryForObject("""
            select count(*) from reconciliation_case c join finance_journal j on c.journal_id=j.id
            where j.source_event=? and c.state='MATCHED' and c.reason='EXACT' and c.revision=2 and c.diff_minor=0
            """,Integer.class,event));
        System.out.println("PASS late journal plus case atomic rollback, retry and duplicate");
    }
}
