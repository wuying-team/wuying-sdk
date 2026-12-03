package com.aliyun.wuying.sdk.internal.http;
import com.aliyun.wuying.sdk.internal.Lifetime;
import okhttp3.OkHttpClient;
/** No DNS/socket or request can escape a deterministic stream-ingress test. */
public final class OfflineHttpFactory {
 private OfflineHttpFactory(){}
 public static HttpRpc create(Lifetime life){return new HttpRpc(new OkHttpClient.Builder().addInterceptor(chain->{throw new AssertionError("Unexpected HTTP in offline stream fixture");}).build(),life);}
}
