package com.aliyun.wuying.sdk.internal.transport;
import com.aliyun.wuying.sdk.CallContext;
import java.net.URI;
import javax.net.ssl.SSLSocketFactory;
public final class SocketTestFactory {
    private SocketTestFactory() { }
    public static SocketConnection trusted(URI uri, int maximum, CallContext context, SSLSocketFactory trust) { return SocketConnection.connect(uri,maximum,context,trust); }
}
