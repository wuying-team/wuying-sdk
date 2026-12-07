package com.aliyun.wuying.sdk.internal.transport;
import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.*;
import com.aliyun.wuying.sdk.model.BusinessException;
import java.util.*;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.ReentrantLock;
/** A bounded gate across atomic allocation, network exchange and settlement. */
final class StreamSendLocks {
    private static final class Gate { final ReentrantLock lock=new ReentrantLock(); int users; long touched=System.nanoTime(); }
    private final Map<String,Gate> gates=new HashMap<>();
    AutoCloseable acquire(CallContext context,String key,Lifetime life) {
        Gate gate; synchronized(this) { gates.entrySet().removeIf(e -> e.getValue().users==0 && System.nanoTime()-e.getValue().touched>=TimeUnit.HOURS.toNanos(1)); gate=gates.get(key); if(gate==null) { if(gates.size()>=64) { throw new BusinessException("OVERLOADED","not_started"); } gate=new Gate(); gates.put(key,gate); } gate.users++; }
        final Gate owned=gate; try { Await.lock(context,owned.lock,life); } catch(RuntimeException e) { synchronized(this) { owned.users--; owned.touched=System.nanoTime(); } throw e; }
        java.util.concurrent.atomic.AtomicBoolean released=new java.util.concurrent.atomic.AtomicBoolean();
        return () -> { if(!released.compareAndSet(false,true)) { return; } owned.lock.unlock(); synchronized(this) { owned.users--; owned.touched=System.nanoTime(); } };
    }
}
