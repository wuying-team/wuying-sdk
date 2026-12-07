package com.aliyun.wuying.sdk.internal.transport;
import com.aliyun.wuying.sdk.internal.ClientEnvironment;
public final class HostTestFactory {
    private HostTestFactory() { }
    public static AgMessageClient create(AgMessageConfig config,AgMessageClient.CredentialProvider provider,TransportStore store,ClientEnvironment environment) { return new AgMessageClient(config,provider,store,environment); }
    public static boolean cancellationObserved(AgMessageClient client,String delivery) { try { java.lang.reflect.Field field = AgMessageClient.class.getDeclaredField("executing"); field.setAccessible(true); Object entry = ((java.util.Map<?,?>)field.get(client)).get(delivery); if (entry == null) { return false; } java.lang.reflect.Field cancelled = entry.getClass().getDeclaredField("cancelled"); cancelled.setAccessible(true); return ((java.util.concurrent.atomic.AtomicBoolean)cancelled.get(entry)).get(); } catch (ReflectiveOperationException e) { throw new AssertionError(e); } }
}
