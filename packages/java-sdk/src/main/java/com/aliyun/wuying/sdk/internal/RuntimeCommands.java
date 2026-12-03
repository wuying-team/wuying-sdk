package com.aliyun.wuying.sdk.internal;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;

import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;

/** Client-owned transient observations. Only validated cloud query facts become events. */
public final class RuntimeCommands implements AutoCloseable {
    public interface RPC {
        CompletionStage<Map<String, Object>> call(
                CallContext ctx, String region, String action, Map<String, String> params);
    }

    private final Lifetime life;
    private final RPC rpc;
    private final AtomicInteger active = new AtomicInteger();
    private final ScheduledThreadPoolExecutor timer =
            new ScheduledThreadPoolExecutor(
                    2,
                    r -> {
                        Thread t = new Thread(r, "wuying-command-events");
                        t.setDaemon(true);
                        return t;
                    });

    public RuntimeCommands(Lifetime life, RPC rpc) {
        this.life = life;
        this.rpc = rpc;
        timer.setRemoveOnCancelPolicy(true);
    }

    private static BusinessException invalid() {
        return new BusinessException("INVALID_ARGUMENT", "not_started");
    }

    private static BusinessException protocol() {
        return new BusinessException("PROTOCOL_ERROR", "unknown");
    }

    private static boolean text(String s) {
        return s != null && !s.trim().isEmpty();
    }

    private static void require(boolean value) {
        if (!value) throw invalid();
    }

    private static <T> CompletionStage<T> failed(BusinessException e) {
        CompletableFuture<T> f = new CompletableFuture<>();
        f.completeExceptionally(e);
        return f;
    }

    private static final class Scope {
        final String region;
        final List<String> ids;
        final long interval;

        Scope(String region, List<String> ids, Long ms) {
            require(
                    text(region)
                            && region.length() <= 64
                            && region.matches("[a-z0-9-]+")
                            && ids != null);
            this.ids = new ArrayList<>(ids);
            require(
                    !this.ids.isEmpty()
                            && this.ids.size() <= 50
                            && new HashSet<>(this.ids).size() == this.ids.size());
            for (String id : this.ids) require(text(id) && id.length() <= 256);
            this.region = region;
            interval = ms == null ? 2000 : ms;
            require(interval >= 10 && interval <= 60000);
        }
    }

    private static Map<String, String> parameters(RunCommandRequest r, Scope s) {
        require(text(r.type) && r.type.length() <= 64 && text(r.commandContent));
        require(
                r.contentEncoding == null
                        || Arrays.asList("PlainText", "Base64").contains(r.contentEncoding));
        require(r.timeoutSeconds == null || r.timeoutSeconds > 0);
        require(r.endUserId == null || text(r.endUserId) && r.endUserId.length() <= 256);
        require(r.commandRole == null || text(r.commandRole) && r.commandRole.length() <= 256);
        if ("Base64".equals(r.contentEncoding)) {
            require(r.commandContent.length() <= 16384);
            try {
                require(
                        Base64.getEncoder()
                                .encodeToString(Base64.getDecoder().decode(r.commandContent))
                                .equals(r.commandContent));
            } catch (IllegalArgumentException e) {
                throw invalid();
            }
        } else
            require(
                    4 * ((r.commandContent.getBytes(StandardCharsets.UTF_8).length + 2) / 3)
                            <= 16384);
        Map<String, String> p = new LinkedHashMap<>();
        p.put("RegionId", s.region);
        p.put("Type", r.type);
        p.put("CommandContent", r.commandContent);
        for (int i = 0; i < s.ids.size(); i++) p.put("DesktopId." + (i + 1), s.ids.get(i));
        if (r.contentEncoding != null) p.put("ContentEncoding", r.contentEncoding);
        if (r.timeoutSeconds != null) p.put("Timeout", r.timeoutSeconds.toString());
        if (r.endUserId != null) p.put("EndUserId", r.endUserId);
        if (r.commandRole != null) p.put("CommandRole", r.commandRole);
        return p;
    }

    private Lease reserve(CallContext ctx, RuntimeCommandListener observer) {
        life.check(ctx);
        require(observer != null);
        int count;
        do {
            count = active.get();
            if (count >= 32) throw new BusinessException("CONFLICT", "not_started");
        } while (!active.compareAndSet(count, count + 1));
        try {
            return new Lease(ctx.child(Duration.ofHours(1)));
        } catch (RuntimeException e) {
            active.decrementAndGet();
            throw e;
        }
    }

    private final class Lease {
        final CallContext call;
        final AtomicBoolean released = new AtomicBoolean();
        AutoCloseable registration;

        Lease(CallContext call) {
            this.call = call;
            try {
                registration = life.register(call::cancel);
            } catch (RuntimeException e) {
                call.close();
                throw e;
            }
        }

        void release() {
            if (released.compareAndSet(false, true)) {
                releaseHook(registration);
                call.close();
                active.decrementAndGet();
            }
        }
    }

    public CompletionStage<RuntimeCommandSubscription> run(
            RunCommandRequest request, RuntimeCommandListener observer, CallContext ctx) {
        final Scope scope;
        final Map<String, String> params;
        final Lease lease;
        try {
            require(request != null);
            scope = new Scope(request.regionId, request.desktopIds, request.pollIntervalMs);
            params = parameters(request, scope);
            lease = reserve(ctx, observer);
        } catch (BusinessException e) {
            return failed(e);
        }
        final CompletionStage<Map<String, Object>> submitted;
        try {
            submitted = rpc.call(lease.call, scope.region, "RunCommand", params);
        } catch (RuntimeException e) {
            lease.release();
            return failed(safe(e));
        }
        return submitted.handle(
                (value, error) -> {
                    if (error != null) {
                        lease.release();
                        throw safe(error);
                    }
                    try {
                        Object invoke = value.get("InvokeId"), requestId = value.get("RequestId");
                        if (!(invoke instanceof String)
                                || !text((String) invoke)
                                || ((String) invoke).length() > 256
                                || !(requestId instanceof String)
                                || !text((String) requestId)
                                || ((String) requestId).length() > 256) throw protocol();
                        RuntimeCommandReceipt receipt = new RuntimeCommandReceipt();
                        receipt.regionId = scope.region;
                        receipt.desktopIds = scope.ids;
                        receipt.invokeId = (String) invoke;
                        receipt.requestId = (String) requestId;
                        Watch watch = new Watch(lease, scope, receipt, observer);
                        watch.emit("accepted", null, null);
                        watch.start();
                        return watch;
                    } catch (RuntimeException e) {
                        lease.release();
                        throw e;
                    }
                });
    }

    public CompletionStage<RuntimeCommandSubscription> observe(
            SubscribeCommandRequest request, RuntimeCommandListener observer, CallContext ctx) {
        try {
            require(request != null && text(request.invokeId) && request.invokeId.length() <= 256);
            Scope s = new Scope(request.regionId, request.desktopIds, request.pollIntervalMs);
            Lease lease = reserve(ctx, observer);
            RuntimeCommandReceipt receipt = new RuntimeCommandReceipt();
            receipt.regionId = s.region;
            receipt.desktopIds = s.ids;
            receipt.invokeId = request.invokeId;
            receipt.requestId = "";
            Watch watch = new Watch(lease, s, receipt, observer);
            watch.start();
            return CompletableFuture.completedFuture(watch);
        } catch (BusinessException e) {
            return failed(e);
        }
    }

    private static BusinessException safe(Throwable e) {
        while (e instanceof CompletionException && e.getCause() != null) e = e.getCause();
        return e instanceof BusinessException
                ? (BusinessException) e
                : new BusinessException("OUTCOME_UNKNOWN", "unknown");
    }

    private static void releaseHook(AutoCloseable c) {
        if (c != null)
            try {
                c.close();
            } catch (Exception ignored) {
            }
    }

    private static <T> T copy(T value, Class<T> type) {
        return Json.convert(Json.tree(value), type);
    }

    private final class Watch implements RuntimeCommandSubscription {
        final Lease lease;
        final Scope scope;
        final RuntimeCommandReceipt receipt;
        final RuntimeCommandListener observer;
        final Map<String, CommandDesktopResult> states = new LinkedHashMap<>();
        boolean ended;
        AutoCloseable cancellation, registration;
        ScheduledFuture<?> deadline, next;

        Watch(
                Lease lease,
                Scope scope,
                RuntimeCommandReceipt receipt,
                RuntimeCommandListener observer) {
            this.lease = lease;
            this.scope = scope;
            this.receipt = receipt;
            this.observer = observer;
        }

        public RuntimeCommandReceipt getReceipt() {
            return copy(receipt, RuntimeCommandReceipt.class);
        }

        public synchronized void unsubscribe() {
            if (ended) return;
            ended = true;
            cleanup();
        }

        private void cleanup() {
            if (deadline != null) deadline.cancel(false);
            if (next != null) next.cancel(false);
            releaseHook(cancellation);
            releaseHook(registration);
            lease.release();
        }

        private synchronized void fail(BusinessException e) {
            if (ended) return;
            ended = true;
            cleanup();
            BusinessException observation =
                    new BusinessException(
                            e.getCode(),
                            "unknown",
                            false,
                            e.getTraceId(),
                            e.getHttpStatus(),
                            e.getRemoteCode(),
                            e.getRequestId());
            try {
                observer.onError(observation);
            } catch (RuntimeException ignored) {
            }
        }

        private BusinessException stopped() {
            return new BusinessException(
                    life.isClosed()
                            ? "CLIENT_CLOSED"
                            : lease.call.remainingNanos() == 0 ? "TIMEOUT" : "CANCELLED",
                    "unknown");
        }

        private void emit(
                String kind, CommandDesktopResult row, List<CommandDesktopResult> results) {
            RuntimeCommandEvent event = new RuntimeCommandEvent();
            event.kind = kind;
            event.receipt = getReceipt();
            if (row != null) event.result = copy(row, CommandDesktopResult.class);
            if (results != null) {
                event.results = new ArrayList<>();
                event.allSucceeded = true;
                for (CommandDesktopResult result : results) {
                    event.results.add(copy(result, CommandDesktopResult.class));
                    event.allSucceeded &= result.success;
                }
            }
            try {
                observer.onEvent(event);
            } catch (RuntimeException ignored) {
            }
        }

        synchronized void start() {
            try {
                if (life.isClosed()) {
                    fail(stopped());
                    return;
                }
                if (lease.call.isCancelled() || lease.call.remainingNanos() == 0) {
                    fail(stopped());
                    return;
                }
                registration =
                        life.register(
                                () -> fail(new BusinessException("CLIENT_CLOSED", "unknown")));
                cancellation = lease.call.onCancel(() -> fail(stopped()));
                if (ended) {
                    releaseHook(registration);
                    releaseHook(cancellation);
                    return;
                }
                deadline =
                        timer.schedule(
                                () -> fail(new BusinessException("TIMEOUT", "unknown")),
                                lease.call.remainingNanos(),
                                TimeUnit.NANOSECONDS);
                next =
                        timer.schedule(
                                () -> poll("", new HashSet<>(), new LinkedHashMap<>(), 0),
                                0,
                                TimeUnit.MILLISECONDS);
            } catch (RuntimeException e) {
                fail(life.isClosed() ? new BusinessException("CLIENT_CLOSED", "unknown") : safe(e));
            }
        }

        synchronized void poll(
                String token,
                Set<String> tokens,
                Map<String, CommandDesktopResult> batch,
                int page) {
            if (ended) return;
            if (lease.call.isCancelled() || lease.call.remainingNanos() == 0) {
                fail(stopped());
                return;
            }
            if (page >= 10) {
                fail(protocol());
                return;
            }
            Map<String, String> params = new LinkedHashMap<>();
            params.put("RegionId", scope.region);
            params.put("InvokeId", receipt.invokeId);
            params.put("IncludeOutput", "true");
            params.put("IncludeInvokeDesktops", "true");
            params.put("ContentEncoding", "PlainText");
            params.put("MaxResults", "50");
            for (int i = 0; i < scope.ids.size(); i++)
                params.put("DesktopIds." + (i + 1), scope.ids.get(i));
            if (!token.isEmpty()) params.put("NextToken", token);
            try {
                rpc.call(lease.call, scope.region, "DescribeInvocations", params)
                        .whenComplete(
                                (value, error) -> {
                                    synchronized (Watch.this) {
                                        if (ended) return;
                                        if (error != null) {
                                            fail(
                                                    lease.call.isCancelled()
                                                                    || lease.call.remainingNanos()
                                                                            == 0
                                                            ? stopped()
                                                            : safe(error));
                                            return;
                                        }
                                        try {
                                            for (CommandDesktopResult row :
                                                    rows(value, receipt.invokeId, scope.ids)) {
                                                if (batch.put(row.desktopId, row) != null)
                                                    throw protocol();
                                            }
                                            Object raw = value.get("NextToken");
                                            if (raw != null && !(raw instanceof String))
                                                throw protocol();
                                            String cursor = raw == null ? "" : (String) raw;
                                            if (!cursor.isEmpty()) {
                                                if (!text(cursor) || !tokens.add(cursor))
                                                    throw protocol();
                                                poll(cursor, tokens, batch, page + 1);
                                                return;
                                            }
                                            for (CommandDesktopResult row : batch.values()) {
                                                CommandDesktopResult old =
                                                        states.get(row.desktopId);
                                                if (old != null
                                                        && (old.terminal
                                                                || Json.tree(old)
                                                                        .equals(Json.tree(row))))
                                                    continue;
                                                states.put(row.desktopId, row);
                                                emit("desktop", row, null);
                                                if (ended) return;
                                            }
                                            boolean complete = true;
                                            List<CommandDesktopResult> results = new ArrayList<>();
                                            for (String id : scope.ids) {
                                                CommandDesktopResult row = states.get(id);
                                                if (row == null || !row.terminal) complete = false;
                                                else results.add(row);
                                            }
                                            if (complete) {
                                                ended = true;
                                                cleanup();
                                                emit("completed", null, results);
                                                return;
                                            }
                                            next =
                                                    timer.schedule(
                                                            () ->
                                                                    poll(
                                                                            "",
                                                                            new HashSet<>(),
                                                                            new LinkedHashMap<>(),
                                                                            0),
                                                            scope.interval,
                                                            TimeUnit.MILLISECONDS);
                                        } catch (RuntimeException e) {
                                            fail(safe(e));
                                        }
                                    }
                                });
            } catch (RuntimeException e) {
                fail(safe(e));
            }
        }
    }

    private static String string(Object value) {
        if (value == null) return "";
        if (!(value instanceof String)) throw protocol();
        return (String) value;
    }

    private static String clipped(String s, int max) {
        int bytes = 0, end = 0;
        while (end < s.length()) {
            int point = s.codePointAt(end);
            int size = point <= 127 ? 1 : point <= 2047 ? 2 : point <= 65535 ? 3 : 4;
            if (bytes + size > max) break;
            bytes += size;
            end += Character.charCount(point);
        }
        return s.substring(0, end);
    }

    private static List<CommandDesktopResult> rows(
            Map<String, Object> value, String invoke, List<String> ids) {
        Object calls = value.get("Invocations");
        if (!(calls instanceof List) || ((List<?>) calls).size() > 1) throw protocol();
        List<CommandDesktopResult> out = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (Object raw : (List<?>) calls) {
            if (!(raw instanceof Map)) throw protocol();
            Map<?, ?> call = (Map<?, ?>) raw;
            if (!invoke.equals(call.get("InvokeId"))
                    || !(call.get("InvokeDesktops") instanceof List)) throw protocol();
            for (Object item : (List<?>) call.get("InvokeDesktops")) {
                if (!(item instanceof Map)) throw protocol();
                Map<?, ?> row = (Map<?, ?>) item;
                String id = string(row.get("DesktopId")),
                        status = string(row.get("InvocationStatus"));
                if (!ids.contains(id) || !seen.add(id) || !text(status)) throw protocol();
                CommandDesktopResult result = new CommandDesktopResult();
                result.desktopId = id;
                result.status = status;
                String lower = status.toLowerCase(Locale.ROOT);
                result.terminal =
                        Arrays.asList(
                                        "success",
                                        "failed",
                                        "aborted",
                                        "timeout",
                                        "cancelled",
                                        "terminated",
                                        "stopped",
                                        "error",
                                        "invalid")
                                .contains(lower);
                Object exit = row.get("ExitCode");
                if (exit != null) {
                    if (!(exit instanceof String) && !(exit instanceof Number)) throw protocol();
                    String decimal = exit.toString();
                    if (!decimal.matches("-?\\d{1,19}")) throw protocol();
                    BigInteger n = new BigInteger(decimal);
                    if (n.bitLength() > 63) throw protocol();
                    result.exitCode = n.toString();
                }
                if ("success".equals(lower) && result.exitCode == null) throw protocol();
                result.success = "success".equals(lower) && "0".equals(result.exitCode);
                Object dropped = row.get("Dropped");
                if (dropped != null) {
                    if (!(dropped instanceof Number) || !dropped.toString().matches("\\d{1,18}"))
                        throw protocol();
                    result.dropped = Long.parseLong(dropped.toString());
                }
                String output = string(row.get("Output")), info = string(row.get("ErrorInfo"));
                result.output = clipped(output, 16384);
                result.outputTruncated = result.dropped > 0 || !result.output.equals(output);
                result.errorInfo = clipped(info, 8192);
                result.errorInfoTruncated = !result.errorInfo.equals(info);
                result.errorCode = clipped(string(row.get("ErrorCode")), 512);
                out.add(result);
            }
        }
        return out;
    }

    @Override
    public void close() {
        timer.shutdownNow();
    }
}
