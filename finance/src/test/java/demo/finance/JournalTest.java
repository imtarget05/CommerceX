package demo.finance;

import static org.junit.jupiter.api.Assertions.*;
import java.security.KeyPairGenerator;
import java.util.Base64;
import java.util.UUID;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import java.util.concurrent.*;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;

@SpringBootTest
class JournalTest {
    @DynamicPropertySource
    static void testSecurity(DynamicPropertyRegistry properties) throws Exception {
        var generator = KeyPairGenerator.getInstance("RSA");
        generator.initialize(2048);
        var publicKey = generator.generateKeyPair().getPublic().getEncoded();
        properties.add("finance.jwt-key", () -> Base64.getEncoder().encodeToString(publicKey));
        properties.add("finance.issuer", () -> "https://journal-test.invalid");
    }

    @Autowired Journal journal;
    @Autowired JdbcTemplate db;
    @Autowired TransactionTemplate tx;

    @Test void posting() throws Exception {
        assertTrue(db.queryForObject("select current_schema()",String.class).matches("finance_test_[a-f0-9]+"));
        var id = UUID.nameUUIDFromBytes("fixture-capture".getBytes(java.nio.charset.StandardCharsets.UTF_8));
        var capture = new Journal.Movement("demo",id,"cap1","payment.captured","EUR",1250);
        if ("yes".equals(System.getenv("FINANCE_VERIFY_RESTART"))) {
            UUID original = db.queryForObject("select id from finance_journal where source_event=?",UUID.class,id);
            assertEquals(original,journal.post(capture));
            assertEquals(2,db.queryForObject("select count(*) from finance_journal",Integer.class));
            return;
        }
        var pool = Executors.newFixedThreadPool(8);
        try {
            var jobs = IntStream.range(0,20).mapToObj(i -> pool.submit(() -> journal.post(capture))).toList();
            var first = jobs.get(0).get(10,TimeUnit.SECONDS);
            for (var job : jobs) assertEquals(first,job.get(10,TimeUnit.SECONDS));
        } finally {
            pool.shutdownNow();
        }
        assertThrows(IllegalStateException.class, () -> journal.post(
            new Journal.Movement("demo",id,"cap1","payment.captured","EUR",1251)));
        var refund = new Journal.Movement("demo",UUID.randomUUID(),"ref1","payment.refunded","EUR",250);
        assertThrows(IllegalStateException.class, () -> tx.executeWithoutResult(s -> {
            journal.post(refund);
            throw new IllegalStateException("fault before commit");
        }));
        assertEquals(1,db.queryForObject("select count(*) from finance_journal",Integer.class));
        journal.post(refund);
        assertEquals(2,db.queryForObject("""
            select count(*) from (select journal_id,currency from finance_journal_line
            group by journal_id,currency having count(*)=2 and
            sum(case side when 'DEBIT' then minor_amount else -minor_amount end)=0) j
            """,Integer.class));
        assertEquals(1000L,db.queryForObject("""
            select sum(case side when 'DEBIT' then minor_amount else -minor_amount end)
            from finance_journal_line where account_code='PROCESSOR_CLEARING'
            """,Long.class));
        assertThrows(DataAccessException.class, () -> db.update("delete from finance_journal"));
    }
}
