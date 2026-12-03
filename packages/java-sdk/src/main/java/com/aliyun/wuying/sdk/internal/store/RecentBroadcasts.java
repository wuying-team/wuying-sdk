package com.aliyun.wuying.sdk.internal.store;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;
import java.util.*;
import java.util.concurrent.TimeUnit;
/** Broadcast delivery classification survives restart for the bounded late-response window. */
public final class RecentBroadcasts {
    private RecentBroadcasts() { }
    public static final long RETENTION_MS=TimeUnit.HOURS.toMillis(24);
    public static void reserve(JsonStore.Tx tx,String scope,String id,long now) {
        int retained=0; for(Map.Entry<String,JsonNode> entry:tx.scan(scope,"relayBroadcast/").entrySet()) { if(now-entry.getValue().asLong()>RETENTION_MS) { tx.remove(scope,entry.getKey()); } else { retained++; } }
        if(tx.get(scope,"relayBroadcast/"+id)==null && retained>=4096) { throw new BusinessException("OVERLOADED","not_started"); } tx.put(scope,"relayBroadcast/"+id,Json.tree(now));
    }
    public static boolean contains(JsonStore store,String scope,String id,long now) { JsonNode issued=store.get(scope,"relayBroadcast/"+id); return issued!=null && now-issued.asLong()<=RETENTION_MS; }
}
