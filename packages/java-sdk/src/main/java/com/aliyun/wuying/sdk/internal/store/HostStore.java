package com.aliyun.wuying.sdk.internal.store;
import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.transport.TransportStore;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;
import java.util.*;
import java.util.function.Function;
/** Adapts host transactions without creating a second database or owning host close. */
public final class HostStore implements JsonStore {
    private final TransportStore host;
    public HostStore(TransportStore host) { if (host == null) { throw new BusinessException("INVALID_ARGUMENT","not_started"); } this.host = host; }
    @Override public <T> T transaction(CallContext context,Function<Tx,T> work) {
        if(context==null) { try(CallContext bounded=CallContext.withTimeout(java.time.Duration.ofSeconds(5))) { return transaction(bounded,work); } }
        try { return host.transaction(context,tx -> work.apply(new Tx() {
            public JsonNode get(String scope,String key) { byte[] value = tx.get(scope,key); return value == null ? null : Json.parse(value); }
            public void put(String scope,String key,JsonNode value) { tx.put(scope,key,Json.bytes(value)); }
            public void remove(String scope,String key) { tx.remove(scope,key); }
            public Map<String,JsonNode> scan(String scope,String prefix) { Map<String,JsonNode> result = new LinkedHashMap<>(); tx.scan(scope,prefix).forEach((k,v) -> result.put(k,Json.parse(v))); return result; }
        })); } catch (BusinessException e) { throw e; } catch (RuntimeException e) { throw new BusinessException("STORAGE_UNAVAILABLE","not_started"); }
    }
    @Override public void close() { }
}
