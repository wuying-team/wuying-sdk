package com.aliyun.wuying.sdk.internal.store;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.BusinessException;
import java.nio.file.Path;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import static org.junit.jupiter.api.Assertions.*;
class RecentBroadcastsTest {
 @TempDir Path temp;
 @Test void retentionWindowFreesCapacityAndSurvivesReopen() {
  Path path=temp.resolve("broadcast.db"); long now=100000;
  try(Database db=new Database(path)) { db.transaction(null,tx -> { for(int n=0;n<4096;n++) { tx.put("a","relayBroadcast/"+n,Json.tree(now)); } return null; }); assertThrows(BusinessException.class,() -> db.transaction(null,tx -> { RecentBroadcasts.reserve(tx,"a","full",now); return null; })); db.transaction(null,tx -> { RecentBroadcasts.reserve(tx,"a","new",now+RecentBroadcasts.RETENTION_MS+1); return null; }); assertEquals(1,db.scan("a","relayBroadcast/").size()); }
  try(Database db=new Database(path)) { assertTrue(RecentBroadcasts.contains(db,"a","new",now+RecentBroadcasts.RETENTION_MS+2)); assertFalse(RecentBroadcasts.contains(db,"a","0",now+RecentBroadcasts.RETENTION_MS+2)); }
 }
}
