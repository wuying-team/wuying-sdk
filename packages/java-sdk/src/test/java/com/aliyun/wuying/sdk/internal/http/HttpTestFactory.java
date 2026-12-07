package com.aliyun.wuying.sdk.internal.http;
import com.aliyun.wuying.sdk.internal.Lifetime;
import okhttp3.OkHttpClient;
import okhttp3.tls.HandshakeCertificates;
public final class HttpTestFactory {
    private HttpTestFactory() { }
    public static HttpRpc trusted(HandshakeCertificates trust, Lifetime life) { return new HttpRpc(new OkHttpClient.Builder().sslSocketFactory(trust.sslSocketFactory(),trust.trustManager()).followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false).build(),life); }
}
