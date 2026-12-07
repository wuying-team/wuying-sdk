package com.aliyun.wuying.sdk.internal.store;
import com.aliyun.wuying.sdk.*;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.*;
import static org.junit.jupiter.api.Assertions.*;
class RelayLedgerTest {
    @TempDir Path temp;
    @Test void concurrentClaimsHaveOneOwnerAndDifferentContentCannotClaim() throws Exception {
        try (Database db = new Database(temp.resolve("claims.db"))) {
            RelayLedger ledger = new RelayLedger(db,"account"); ExecutorService pool = Executors.newFixedThreadPool(8); Set<String> owners = new HashSet<>();
            try { List<Future<String>> results = new ArrayList<>(); for (int n=0;n<32;n++) { final String id = "claim-"+n; results.add(pool.submit(() -> ledger.claim(CallContext.defaults(),"delivery","hash","session",id,1).path("claimId").asText())); } for (Future<String> result : results) { owners.add(result.get(5,TimeUnit.SECONDS)); } } finally { pool.shutdownNow(); }
            assertEquals(1,owners.size()); assertEquals("PROTOCOL_ERROR",assertThrows(BusinessException.class,() -> ledger.claim(CallContext.defaults(),"delivery","other","session","new",2)).getCode());
        }
    }
    @Test void crashUncertainClaimNeverExpiresOrReexecutes() {
        Path path = temp.resolve("pending.db"); try (Database db = new Database(path)) { new RelayLedger(db,"account").claim(CallContext.defaults(),"delivery","hash","old-session","old-claim",1); }
        try (Database db = new Database(path)) { RelayLedger ledger = new RelayLedger(db,"account"); ledger.prune(CallContext.defaults(),Long.MAX_VALUE,256); JsonNode row = ledger.claim(CallContext.defaults(),"delivery","hash","new-session","new-claim",Long.MAX_VALUE); assertEquals("old-claim",row.path("claimId").asText()); assertFalse(row.path("completed").asBoolean()); }
    }
    @Test void completeIsCompareAndSetAndOnlyExpiredCompletedRowsArePruned() {
        try (Database db = new Database(temp.resolve("complete.db"))) { RelayLedger ledger = new RelayLedger(db,"account"); ledger.claim(CallContext.defaults(),"delivery","hash","session","owner",1);
            assertThrows(BusinessException.class,() -> ledger.complete(CallContext.defaults(),"delivery","stale","hash",Json.object())); assertFalse(db.get("account","relayDedup/delivery").path("completed").asBoolean());
            ledger.complete(CallContext.defaults(),"delivery","owner","hash",Json.object().put("value",1)); ledger.complete(CallContext.defaults(),"delivery","owner","hash",Json.object().put("value",1));
            assertThrows(BusinessException.class,() -> ledger.complete(CallContext.defaults(),"delivery","owner","hash",Json.object().put("value",2))); ledger.prune(CallContext.defaults(),2,1); assertNull(db.get("account","relayDedup/delivery"));
        }
    }
}
