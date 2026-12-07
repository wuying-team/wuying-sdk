package com.aliyun.wuying.sdk.internal.store;
import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.fasterxml.jackson.databind.JsonNode;
import java.util.*;
import java.util.function.Function;
/** Instance-owned transactional storage boundary shared by business and host transports. */
public interface JsonStore extends AutoCloseable {
    interface Tx {
        JsonNode get(String scope,String key);
        void put(String scope,String key,JsonNode value);
        void remove(String scope,String key);
        Map<String,JsonNode> scan(String scope,String prefix);
        default void removePrefix(String scope,String prefix) { for (String key : scan(scope,prefix).keySet()) { remove(scope,key); } }
    }
    <T> T transaction(CallContext context,Function<Tx,T> work);
    default JsonNode get(String scope,String key) { return transaction(null,tx -> tx.get(scope,key)); }
    default void put(String scope,String key,JsonNode value) { transaction(null,tx -> { tx.put(scope,key,value); return null; }); }
    default Map<String,JsonNode> scan(String scope,String prefix) { return transaction(null,tx -> tx.scan(scope,prefix)); }
    default String instance(String scope) { return transaction(null,tx -> { JsonNode previous = tx.get(scope,"instanceId"); if (previous != null) { return previous.asText(); } String id = UUID.randomUUID().toString(); tx.put(scope,"instanceId",Json.tree(id)); return id; }); }
    @Override void close();
}
