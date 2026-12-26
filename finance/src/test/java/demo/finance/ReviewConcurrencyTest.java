package demo.finance;

import static org.junit.jupiter.api.Assertions.*;

import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Map;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.RSASSASigner;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.RANDOM_PORT)
class ReviewConcurrencyTest {
    static KeyPair signing;

    @DynamicPropertySource
    static void security(DynamicPropertyRegistry properties) throws Exception {
        signing=KeyPairGenerator.getInstance("RSA").generateKeyPair();
        properties.add("finance.jwt-key", () -> Base64.getEncoder().encodeToString(signing.getPublic().getEncoded()));
        properties.add("finance.issuer", () -> "https://review-test.invalid");
    }

    @Autowired JdbcTemplate db;
    @Autowired TestRestTemplate http;

    String token(String actor, String scope) throws Exception {
        var claims=new JWTClaimsSet.Builder().issuer("https://review-test.invalid").subject(actor)
            .audience("commerce-finance").claim("tenant_id","commerce-demo").claim("scope",scope)
            .expirationTime(new java.util.Date(System.currentTimeMillis()+120000)).build();
        var jwt=new SignedJWT(new JWSHeader(JWSAlgorithm.RS256),claims);
        jwt.sign(new RSASSASigner(signing.getPrivate()));
        return jwt.serialize();
    }

    String seedCase(String suffix) {
        assertTrue(db.queryForObject("select current_schema()",String.class).matches("finance_test_[a-f0-9]+"));
        String importId=db.queryForObject("""
            INSERT INTO settlement_import(tenant,source,digest,row_count,importer)
            VALUES('commerce-demo','simulator',?,1,'synthetic-importer') RETURNING id
            """,String.class,"review-"+suffix);
        db.update("""
            INSERT INTO settlement_line(import_id,row_no,provider_ref,currency,minor_amount,state)
            VALUES(?::uuid,1,?,'EUR',100,'MISMATCH')
            """,importId,"ref-"+suffix);
        return db.queryForObject("""
            INSERT INTO reconciliation_case(tenant,import_id,row_no,payment_ref,diff_minor,reason,state)
            VALUES('commerce-demo',?::uuid,1,?,17,'AMOUNT','MISMATCH') RETURNING id
            """,String.class,importId,"ref-"+suffix);
    }

    int review(String id, String actor, String scope, String reason) throws Exception {
        var headers=new HttpHeaders();
        headers.setBearerAuth(token(actor,scope));
        var body=Map.of("expected_revision",1,"decision","RESOLVED", "reason",reason,
            "operation_key","review1");
        return http.postForEntity("/finance/v1/cases/"+id+"/review",
            new HttpEntity<>(body,headers),Map.class).getStatusCode().value();
    }

    @Test
    void exactlyOneOfTwentyReviewersWins() throws Exception {
        String id=seedCase("race");
        assertEquals(403,review(id,"reader","finance:read","checked"));
        assertEquals(403,review(id,"synthetic-importer","finance:review","checked"));
        var start=new CyclicBarrier(20);
        var pool=Executors.newFixedThreadPool(20);
        var jobs=new ArrayList<Future<Integer>>();
        try {
            for(int index=0;index<20;index++) {
                String actor="reviewer-"+index;
                jobs.add(pool.submit(() -> {
                    start.await(15,TimeUnit.SECONDS);
                    return review(id,actor,"finance:review","checked");
                }));
            }
            int winners=0;
            for(var job:jobs) {
                int status=job.get(30,TimeUnit.SECONDS);
                if(status==200) winners++;
                else assertEquals(409,status);
            }
            assertEquals(1,winners);
        } finally { pool.shutdownNow(); }
        String winner=db.queryForObject(
            "SELECT reviewer FROM reconciliation_case WHERE id=?::uuid AND revision=2 AND state='RESOLVED'",
            String.class,id);
        assertEquals(200,review(id,winner,"finance:review","checked"));
        assertEquals(409,review(id,winner,"finance:review","changed"));
        assertEquals(1,db.queryForObject(
            "SELECT count(*) FROM finance_review WHERE case_id=?::uuid",Integer.class,id));
    }

    @Test
    void failedJpaUpdateRollsBackReviewReceipt() throws Exception {
        String id=seedCase("rollback");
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
            assertEquals(409,review(id,"rollback-reviewer","finance:review","checked"));
            assertTrue(db.queryForObject("SELECT is_called FROM review_fault_seen",Boolean.class));
            assertEquals(0,db.queryForObject(
                "SELECT count(*) FROM finance_review WHERE case_id=?::uuid",Integer.class,id));
            assertEquals(1,db.queryForObject("""
                SELECT count(*) FROM reconciliation_case WHERE id=?::uuid AND revision=1
                AND reviewer IS NULL AND state='MISMATCH'
                """,Integer.class,id));
        } finally { db.execute("DROP TRIGGER review_fault ON reconciliation_case"); }
        assertEquals(200,review(id,"rollback-reviewer","finance:review","checked"));
        assertEquals(1,db.queryForObject("""
            SELECT count(*) FROM reconciliation_case c JOIN finance_review r ON r.case_id=c.id
            WHERE c.id=?::uuid AND c.revision=2 AND c.reviewer=r.actor AND c.state='RESOLVED'
            """,Integer.class,id));
    }
}
