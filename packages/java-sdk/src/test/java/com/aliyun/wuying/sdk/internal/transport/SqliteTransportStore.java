package com.aliyun.wuying.sdk.internal.transport;
import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.store.Database;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.fasterxml.jackson.databind.JsonNode;
import java.nio.file.Path;
import java.util.*;
import java.util.function.Function;
/** A persistent host Store with the same schema, OS lock and file permissions as the root Client. */
public final class SqliteTransportStore implements TransportStore {
    private final Database database;
    public SqliteTransportStore(Path file) { database = new Database(file); }
    @Override public <T> T transaction(CallContext context,Function<Transaction,T> operation) {
        return database.transaction(context,tx -> operation.apply(new Transaction() {
            public byte[] get(String scope,String key) { JsonNode value = tx.get(scope,key); return value == null ? null : Json.bytes(value); }
            public void put(String scope,String key,byte[] value) { tx.put(scope,key,Json.parse(value)); }
            public void remove(String scope,String key) { tx.remove(scope,key); }
            public Map<String,byte[]> scan(String scope,String prefix) { Map<String,byte[]> result = new LinkedHashMap<>(); tx.scan(scope,prefix).forEach((k,v) -> result.put(k,Json.bytes(v))); return result; }
        }));
    }
    @Override public void close() { database.close(); }
}
