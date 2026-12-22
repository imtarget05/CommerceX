package demo.finance;

import java.security.*;
import java.security.spec.X509EncodedKeySpec;
import java.util.*;
import java.nio.charset.StandardCharsets;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class Settlement {
    private final JdbcTemplate db;
    private final String verificationKey;
    public record Result(UUID importId, int rows, int matched) {}

    public Settlement(JdbcTemplate db, @Value("${finance.verification-key:}") String verificationKey) {
        this.db = db;
        this.verificationKey = verificationKey;
    }

    private void verify(String source, byte[] file, byte[] signature) {
        if (verificationKey.isBlank()) throw new IllegalStateException("No simulator key configured");
        try {
            var key = KeyFactory.getInstance("Ed25519").generatePublic(
                new X509EncodedKeySpec(Base64.getDecoder().decode(verificationKey)));
            var verifier = Signature.getInstance("Ed25519");
            verifier.initVerify(key);
            verifier.update(("commerce-demo\n"+source+"\n").getBytes(StandardCharsets.UTF_8));
            verifier.update(file);
            if (!verifier.verify(signature)) throw new SecurityException("Invalid settlement signature");
        } catch (GeneralSecurityException error) {
            throw new SecurityException("Cannot verify settlement",error);
        }
    }

    @Transactional
    public Result ingest(String importer, String source, String request, byte[] file, byte[] signature) {
        if (!source.matches("[A-Za-z0-9_-]{1,80}") || !request.matches("[A-Za-z0-9_-]{1,128}")
            || file.length>1_048_576) throw new IllegalArgumentException("Invalid import metadata");
        verify(source,file,signature);
        String digest;
        try {
            digest = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(file));
        } catch (NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
        String[] rows = new String(file,StandardCharsets.US_ASCII).split("\\r?\\n",-1);
        int n = rows.length-1-(rows[rows.length-1].isEmpty()?1:0);
        if (!rows[0].equals("provider_ref,currency,minor_amount") || n<1 || n>5000)
            throw new IllegalArgumentException("Invalid settlement format");
        int created = db.update("""
            INSERT INTO settlement_import(tenant,source,digest,row_count,importer) VALUES('commerce-demo',?,?,?,?)
            ON CONFLICT DO NOTHING
            """,source,digest,n,importer);
        UUID id = db.queryForObject("""
            SELECT id FROM settlement_import WHERE tenant='commerce-demo' AND source=? AND digest=?
            """,UUID.class,source,digest);
        db.update("INSERT INTO settlement_request VALUES('commerce-demo',?,?) ON CONFLICT DO NOTHING",request,id);
        if (!id.equals(db.queryForObject("""
            SELECT import_id FROM settlement_request WHERE tenant='commerce-demo' AND request_key=?
            """,UUID.class,request))) throw new IllegalStateException("Idempotency conflict");
        if (created==1) {
            Set<String> seen = new TreeSet<>();
            for (int i=1;i<=n;i++) {
                String[] f = rows[i].split(",",-1);
                if (f.length!=3 || !f[0].matches("[A-Za-z0-9_-]{1,128}") || !seen.add(f[0])
                    || !f[1].matches("EUR|USD|VND") || !f[2].matches("[1-9][0-9]{0,15}")
                    || Long.parseLong(f[2])>9007199254740991L)
                    throw new IllegalArgumentException("Invalid settlement row "+i);
            }
            // Acquire overlapping batches in deterministic order, before reading journals.
            for (String ref:seen) Journal.lockReference(db,"commerce-demo",ref);
            for (int i=1;i<=n;i++) {
                String[] f=rows[i].split(",",-1);
                reconcile(id,i,f[0],f[1],Long.parseLong(f[2]));
            }
        }
        int matched = db.queryForObject("SELECT count(*) FROM settlement_line WHERE import_id=? AND state='MATCHED'",
            Integer.class,id);
        return new Result(id,n,matched);
    }

    private void reconcile(UUID id, int row, String ref, String currency, long amount) {
        var entries = db.queryForList("""
            SELECT id,currency,minor_amount FROM finance_journal WHERE tenant='commerce-demo' AND provider_ref=?
            """,ref);
        if (entries.size()>1) throw new IllegalStateException("Ambiguous provider reference");
        var entry = entries.isEmpty()?Map.of():entries.get(0);
        Long delta = currency.equals(entry.get("currency")) ? amount-(Long)entry.get("minor_amount") : null;
        String reason = entry.isEmpty()?"MISSING":delta==null?"CURRENCY":delta!=0?"AMOUNT":"EXACT";
        String state = reason.equals("EXACT")?"MATCHED":"MISMATCH";
        db.update("INSERT INTO settlement_line VALUES(?,?,?,?,?,?)",id,row,ref,currency,amount,state);
        db.update("""
            INSERT INTO reconciliation_case(tenant,import_id,row_no,payment_ref,journal_id,diff_minor,reason,state)
            VALUES('commerce-demo',?,?,?,?,?,?,?)
            """,id,row,ref,entry.get("id"),delta,reason,state);
    }
}
