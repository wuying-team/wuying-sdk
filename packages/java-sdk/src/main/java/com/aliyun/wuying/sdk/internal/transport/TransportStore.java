package com.aliyun.wuying.sdk.internal.transport;
import com.aliyun.wuying.sdk.CallContext;
import java.util.Map;
import java.util.function.Function;
/** Host-owned storage. Transactions must be exclusive, atomic and durable before returning.
 * Callback views must not escape their transaction. Prefix scans use exact, case-sensitive keys.
 * The host isolates files across clients and closes its injected store after the client closes. */
public interface TransportStore extends AutoCloseable {
    interface Transaction {
        byte[] get(String scope,String key);
        void put(String scope,String key,byte[] value);
        void remove(String scope,String key);
        Map<String,byte[]> scan(String scope,String prefix);
    }
    <T> T transaction(CallContext context,Function<Transaction,T> operation);
    @Override void close();
}
