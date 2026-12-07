package com.aliyun.wuying.sdk.internal.business;
import com.aliyun.wuying.sdk.model.Runtime;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.*;
import com.aliyun.wuying.sdk.internal.auth.Authentication;
import com.aliyun.wuying.sdk.internal.http.HttpRpc;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.internal.store.Database;
import com.aliyun.wuying.sdk.internal.transport.Messaging;
import com.aliyun.wuying.sdk.internal.transport.AgentImClient;
import com.aliyun.wuying.sdk.internal.admin.*;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;

import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.*;

/** Gateway facts stay remote; this service owns only this Client's transport and replica. */
public final class BusinessService implements AutoCloseable {
    public static final class Target {
        public final String runtime, machine, tenant, name, installation, session;
        public volatile JsonNode agents;
        public volatile boolean agentsLoaded;
        public final long controlGeneration;

        Target(
                String runtime,
                String machine,
                String tenant,
                String name,
                String installation,
                String session,
                JsonNode agents,
                long generation) {
            this.runtime = runtime;
            this.machine = machine;
            this.tenant = tenant;
            this.name = name;
            this.installation = installation;
            this.session = session;
            this.agents = agents;
            controlGeneration = generation;
        }
    }

    public final SdkConfig config;
    public final Lifetime life = new Lifetime();
    public final HttpRpc http;
    public final Authentication auth;
    public final Database database;
    public final ScheduledThreadPoolExecutor timer;
    private final ThreadPoolExecutor calls;
    private final ThreadPoolExecutor runtimeHeartbeats;
    private final ConcurrentHashMap<String, Target> pendingHeartbeats = new ConcurrentHashMap<>();
    private final AtomicInteger heartbeatFailureReports = new AtomicInteger();
    private ScheduledFuture<?> runtimeHeartbeat;
    private final Semaphore callbackSlots = new Semaphore(128);
    private final ClientEnvironment environment;
    private final ReentrantLock listGate = new ReentrantLock(),
            runtimeGate = new ReentrantLock(),
            connectGate = new ReentrantLock();
    private final ConcurrentHashMap<String, Target> targets = new ConcurrentHashMap<>();
    private volatile Map<String, Target> directory = Collections.emptyMap();
    private volatile long directoryAt;
    private volatile Messaging messaging;
    private final AgentImClient agentIm;
    private final Map<String, JsonNode> conversationBindings =
            new java.util.concurrent.ConcurrentHashMap<>();
    private final ThreadLocal<String[]> wireOverride = new ThreadLocal<>();

    public <T> T withWireId(String method, String id, java.util.function.Supplier<T> work) {
        String[] previous = wireOverride.get();
        wireOverride.set(new String[] {method, id});
        try {
            return work.get();
        } finally {
            if (previous == null) wireOverride.remove();
            else wireOverride.set(previous);
        }
    }

    private final Set<Runnable> observers = ConcurrentHashMap.newKeySet();
    public final AttachmentService attachments;
    public final Interactions interactions;
    public final NodeQueries queries;
    public final ConversationReads history;
    public final NodeSidebar sidebar;
    public final NodeViews presentations;
    public final LiveProcesses processes;
    public final OperationService operations;
    public final AdminSubscriptions adminSubscriptions;

    public BusinessService(ClientOptions options, SdkConfig config, ClientEnvironment environment) {
        this.config = config;
        this.environment = environment;
        if (options.isAdministrator()) {
            AdminImConfig im = config.getAdminIm();
            if (im == null) throw error("INVALID_ARGUMENT");
            http = null;
            database = null;
            auth = null;
            AdminAuthentication credentials = options.getAdminAuthentication();
            AdminTransport transport = environment.adminTransport(im);
            try {
                AdminImClient.Builder builder = AdminImClient.builder()
                        .transport(transport).tokenProvider(credentials.getTokenProvider());
                if (im.getCursorStore() != null) {
                    builder.cursorStore(credentials.getCursorNamespace(), im.getCursorStore());
                }
                agentIm = AgentImClient.administrator(builder.build());
            } catch (RuntimeException failure) {
                transport.close();
                throw failure;
            }
        } else {
            if (config.getAdminIm() != null) throw error("INVALID_ARGUMENT");
            http = environment.http(config, life);
            try {
                database = new Database(config.getDataPath());
            } catch (RuntimeException e) {
                http.close();
                throw e;
            }
            auth = new Authentication(options, config, http, life);
            agentIm = AgentImClient.member(this::openMessaging);
        }
        calls = pool(8, "api");
        timer = new ScheduledThreadPoolExecutor(2, r -> thread(r, "timer"));
        timer.setRemoveOnCancelPolicy(true);
        runtimeHeartbeats = pool(4, "runtime-heartbeat");
        attachments = new AttachmentService(this);
        interactions = new Interactions(this);
        queries = new NodeQueries(this);
        history = new ConversationReads(this);
        sidebar = new NodeSidebar(this);
        presentations = new NodeViews(this);
        processes = new LiveProcesses(this);
        operations = new OperationService(this);
        adminSubscriptions = new AdminSubscriptions(this);
    }

    private static Thread thread(Runnable r, String name) {
        Thread t = new Thread(r, "wuying-" + name);
        t.setDaemon(true);
        return t;
    }

    private static ThreadPoolExecutor pool(int size, String name) {
        return new ThreadPoolExecutor(
                size,
                size,
                0,
                TimeUnit.MILLISECONDS,
                new ArrayBlockingQueue<>(128),
                r -> thread(r, name),
                new ThreadPoolExecutor.AbortPolicy());
    }

    public void check() {
        life.check();
        if (agentIm.isAdministrator()) throw error("UNSUPPORTED");
    }

    /** Authentication selects an integration; it does not grant cloud or Runtime authority. */
    public void requireUser(CallContext context) {
        life.check(context);
        if (agentIm.isAdministrator()) throw error("UNSUPPORTED");
    }

    public <T> CompletionStage<T> submit(CallContext context, Function<CallContext, T> operation) {
        try {
            requireUser(context);
        } catch (BusinessException failure) {
            CompletableFuture<T> result = new CompletableFuture<>();
            result.completeExceptionally(failure);
            return result;
        }
        return execute(context, operation);
    }

    public <T> CompletionStage<T> adminCall(
            CallContext context, boolean write,
            BiFunction<CallContext, AdminImClient, T> operation) {
        try {
            life.check(context);
            if (!agentIm.isAdministrator()) throw error("UNSUPPORTED");
        } catch (BusinessException failure) {
            CompletableFuture<T> result = new CompletableFuture<>();
            result.completeExceptionally(failure);
            return result;
        }
        return execute(context, c -> {
            try {
                return operation.apply(c, agentIm.administrator());
            } catch (AdminSdkException failure) {
                throw adminFailure(failure, write);
            } catch (IllegalArgumentException failure) {
                throw error("INVALID_ARGUMENT");
            }
        });
    }

    private static BusinessException adminFailure(AdminSdkException failure, boolean write) {
        String code;
        switch (failure.code()) {
            case AUTHORIZATION_DENIED: code = "FORBIDDEN"; break;
            case TOKEN_UNAVAILABLE: code = "UNAUTHENTICATED"; break;
            case PROTOCOL_VIOLATION:
            case HISTORY_PAGE_VIOLATION:
            case HISTORY_SNAPSHOT_MISMATCH: code = "PROTOCOL_ERROR"; break;
            default: code = failure.code().name();
        }
        return new BusinessException(code, write ? "unknown" : "not_started",
                failure.retryable(), null);
    }

    public AdminImClient administrator(CallContext context) {
        life.check(context);
        return agentIm.administrator();
    }

    private <T> CompletionStage<T> execute(CallContext context, Function<CallContext, T> operation) {
        CompletableFuture<T> result = new CompletableFuture<>();
        final CallContext child;
        try {
            life.check(context);
            child = context.child(config.getTimeout());
        } catch (BusinessException e) {
            result.completeExceptionally(e);
            return result;
        }
        final AutoCloseable registration;
        final AtomicBoolean started = new AtomicBoolean();
        try {
            registration =
                    life.register(
                            () -> {
                                result.completeExceptionally(
                                        new BusinessException(
                                                "CLIENT_CLOSED",
                                                started.get() ? "unknown" : "not_started"));
                                child.cancel();
                            });
        } catch (BusinessException e) {
            child.close();
            result.completeExceptionally(e);
            return result;
        }
        final AutoCloseable cancellation =
                child.onCancel(
                        () ->
                                result.completeExceptionally(
                                        new BusinessException(
                                                life.isClosed()
                                                        ? "CLIENT_CLOSED"
                                                        : child.remainingNanos() == 0
                                                                ? "TIMEOUT"
                                                                : "CANCELLED",
                                                started.get() ? "unknown" : "not_started")));
        final ScheduledFuture<?> deadline;
        try {
            deadline =
                    timer.schedule(
                            () -> {
                                result.completeExceptionally(
                                        new BusinessException(
                                                "TIMEOUT",
                                                started.get() ? "unknown" : "not_started"));
                                child.cancel();
                            },
                            child.remainingNanos(),
                            TimeUnit.NANOSECONDS);
        } catch (RejectedExecutionException e) {
            result.completeExceptionally(error("CLIENT_CLOSED"));
            try {
                cancellation.close();
                registration.close();
            } catch (Exception ignored) {
            }
            child.close();
            return result;
        }
        result.whenComplete(
                (v, e) -> {
                    if (result.isCancelled()) {
                        child.cancel();
                    }
                });
        result.whenComplete(
                (v, e) -> {
                    deadline.cancel(false);
                    try {
                        cancellation.close();
                        registration.close();
                    } catch (Exception ignored) {
                    }
                });
        try {
            calls.execute(
                    () -> {
                        if (result.isDone()) {
                            child.close();
                            return;
                        }
                        try {
                            life.check(child);
                            started.set(true);
                            T value = operation.apply(child);
                            life.check();
                            result.complete(value);
                        } catch (BusinessException e) {
                            result.completeExceptionally(e);
                        } catch (Exception e) {
                            result.completeExceptionally(error("PROTOCOL_ERROR"));
                        } finally {
                            try {
                                cancellation.close();
                            } catch (Exception ignored) {
                            }
                            child.close();
                        }
                    });
        } catch (RejectedExecutionException e) {
            result.completeExceptionally(error(life.isClosed() ? "CLIENT_CLOSED" : "OVERLOADED"));
            child.close();
        }
        return result;
    }

    public static <T> Snapshot<T> snapshot(T data, Projection projection) {
        Snapshot<T> s = new Snapshot<>();
        s.data = data;
        s.projection = projection;
        return s;
    }

    public static Projection projection(
            String phase, String coverage, String generation, String version) {
        Projection p = new Projection();
        p.phase = phase;
        p.coverage = coverage;
        p.generation = generation;
        p.viewVersion = version;
        p.statusVersion = "1";
        return p;
    }

    private void list(CallContext ctx) {
        requireUser(ctx);
        if (directoryAt != 0 && System.nanoTime() - directoryAt < TimeUnit.SECONDS.toNanos(60)) {
            life.check(ctx);
            return;
        }
        Await.lock(ctx, listGate, life);
        try {
            if (directoryAt != 0
                    && System.nanoTime() - directoryAt < TimeUnit.SECONDS.toNanos(60)) {
                return;
            }
            Map<String, Target> next = new TreeMap<>();
            Set<String> cursors = new HashSet<>();
            String cursor = "", tenant = "";
            int total = 0;
            for (int page = 1; page <= 100; page++) {
                Map<String, String> params = new LinkedHashMap<>();
                params.put("AgentPlatform", "ENTERPRISE_AGENTIC_COMPUTER");
                params.put("PageNumber", String.valueOf(page));
                params.put("PageSize", "100");
                if (!cursor.isEmpty()) {
                    params.put("NextToken", cursor);
                }
                JsonNode result = auth.call(ctx, "ListAgentInstances", params),
                        rows = result.path("Data");
                if (!rows.isArray() || rows.size() > 100) {
                    throw error("PROTOCOL_ERROR");
                }
                for (JsonNode row : rows) {
                    String id = text(row, "RuntimeId"), owner = text(row, "AliUid");
                    if (id.isEmpty()
                            || id.getBytes(StandardCharsets.UTF_8).length > 64
                            || !owner.matches("[1-9][0-9]*")
                            || next.containsKey(id)) {
                        throw error("PROTOCOL_ERROR");
                    }
                    if (!tenant.isEmpty() && !tenant.equals(owner)) {
                        throw error("FORBIDDEN");
                    }
                    tenant = owner;
                    JsonNode info = row.path("RuntimeResourceInfo");
                    String name =
                            fallback(
                                    first(info, "LocalDeviceName", "ResourceName"),
                                    text(row, "AgentInstanceName"));
                    next.put(
                            id,
                            new Target(
                                    id,
                                    text(row, "AgentImId"),
                                    owner,
                                    name,
                                    "",
                                    "",
                                    Json.array(),
                                    0));
                }
                total += rows.size();
                cursor = text(result, "NextToken");
                int count = result.path("TotalCount").asInt();
                if (cursor.isEmpty() && (rows.size() < 100 || count > 0 && total >= count)) {
                    break;
                }
                if (!cursor.isEmpty() && !cursors.add(cursor) || page == 100) {
                    throw error("PROTOCOL_ERROR");
                }
            }
            life.check(ctx);
            directory = Collections.unmodifiableMap(next);
            directoryAt = System.nanoTime();
            targets.forEach(
                    (id, t) -> {
                        Target d = next.get(id);
                        if (d == null
                                || !d.machine.equals(t.machine)
                                || !d.tenant.equals(t.tenant)) {
                            targets.remove(id, t);
                        }
                    });
        } finally {
            listGate.unlock();
        }
    }

    public String controller(CallContext c, String runtime) {
        list(c);
        if (runtime == null || runtime.isEmpty()) return "";
        Target target = directory.get(runtime);
        if (target == null) throw error("FORBIDDEN");
        return target.machine;
    }

    public String runtimeForController(CallContext c, String controller) {
        list(c);
        String result = null;
        for (Target t : directory.values())
            if (t.machine.equals(controller)) {
                if (result != null && !result.equals(t.runtime)) return null;
                result = t.runtime;
            }
        return result;
    }

    public <T> Snapshot<T> remote(
            CallContext c,
            String runtime,
            String kind,
            com.fasterxml.jackson.databind.node.ObjectNode params,
            Class<T> type) {
        Target target = runtime(c, runtime);
        JsonNode value = queries.read(c, runtime, kind, params);
        if (!current(target)) throw error("FORBIDDEN");
        Projection projection = projection("ready", "partial", target.installation, hash(value));
        return snapshot(Json.convert(value, type), projection);
    }

    public Snapshot<List<Runtime>> runtimes(CallContext ctx) {
        list(ctx);
        List<Runtime> result = new ArrayList<>();
        for (Target t : directory.values()) {
            Runtime r = new Runtime();
            r.runtimeId = t.runtime;
            r.name = t.name;
            r.state = "unknown";
            r.capabilities = new RuntimeCapabilities();
            r.capabilities.agentQuery = unknown();
            r.capabilities.conversationCreate = unknown();
            result.add(r);
        }
        life.check();
        return snapshot(result, projection("ready", "complete", "directory", "1"));
    }

    private static Capability unknown() {
        Capability c = Projector.capability(false);
        c.reasonCode = "AG_CAPABILITIES_UNKNOWN";
        return c;
    }

    public Messaging messaging(CallContext ctx) {
        return agentIm.messaging(ctx);
    }

    private Messaging openMessaging(CallContext ctx) {
        requireUser(ctx);
        life.check(ctx);
        Messaging current = messaging;
        if (current != null) {
            return current;
        }
        Await.lock(ctx, connectGate, life);
        try {
            if (messaging != null) {
                return messaging;
            }
            Messaging created =
                    new Messaging(
                            config,
                            auth::ticket,
                            database,
                            life,
                            new Messaging.Handler() {
                                public void durable(
                                        CallContext context, JsonNode group, JsonNode record) {
                                    Target target = null;
                                    for (Target t : targets.values()) {
                                        if (t.machine.equals(text(record, "senderUserId"))) {
                                            target = t;
                                            break;
                                        }
                                    }
                                    if (target == null) {
                                        throw Values.error("SYNC_NOT_READY");
                                    }
                                    replica(target, true).receive(context, group, record);
                                    changed();
                                }

                                public void transientMessage(
                                        CallContext context, JsonNode group, JsonNode record) {
                                    forwardStream(context, group, record);
                                }

                                public void changed() {
                                    BusinessService.this.changed();
                                }

                                public void error(BusinessException ignored) {
                                    BusinessService.this.changed();
                                }
                            },
                            environment.dialer());
            messaging = created;
            try {
                created.start(ctx);
                life.check();
            } catch (RuntimeException e) {
                messaging = null;
                created.close();
                throw e;
            }
            return created;
        } finally {
            connectGate.unlock();
        }
    }

    public Target runtime(CallContext ctx, String id) {
        if (id == null || id.isEmpty()) {
            throw error("INVALID_ARGUMENT");
        }
        Await.lock(ctx, runtimeGate, life);
        try {
            list(ctx);
            Target d = directory.get(id);
            if (d == null) {
                throw error("FORBIDDEN");
            }
            Messaging m = messaging(ctx);
            Target prior = targets.get(id);
            if (prior != null
                    && prior.controlGeneration != 0
                    && prior.controlGeneration == m.controlGeneration()) {
                return prior;
            }
            if (d.machine.isEmpty()) {
                throw error("UNSUPPORTED");
            }
            Target provisional =
                    new Target(
                            id,
                            d.machine,
                            d.tenant,
                            d.name,
                            "",
                            UUID.randomUUID().toString(),
                            Json.array(),
                            0);
            JsonNode opened =
                    envelope(
                            ctx,
                            provisional,
                            "open",
                            object("protocol", "agui"),
                            UUID.randomUUID().toString());
            String installation = text(opened.path("body").path("gatewayCascade"), "instanceId");
            if (installation.isEmpty()) {
                throw error("PROTOCOL_ERROR");
            }
            long generation = m.controlGeneration();
            JsonNode agents =
                    config.isScopedReadiness()
                            ? Json.array()
                            : rpc(
                                    ctx,
                                    provisional,
                                    "gateway.listAgents",
                                    Json.object(),
                                    UUID.randomUUID().toString());
            if (!agents.isArray()) {
                agents = agents.path("agents");
            }
            if (!agents.isArray() || generation == 0 || generation != m.controlGeneration()) {
                throw error("PROTOCOL_ERROR");
            }
            Target ready =
                    new Target(
                            id,
                            d.machine,
                            d.tenant,
                            d.name,
                            installation,
                            provisional.session,
                            agents.deepCopy(),
                            generation);
            ready.agentsLoaded = !config.isScopedReadiness();
            life.check(ctx);
            targets.put(id, ready);
            startRuntimeHeartbeat();
            database.put(
                    m.state().scope,
                    "runtime/" + id,
                    object(
                            "runtimeId",
                            id,
                            "machine",
                            d.machine,
                            "tenant",
                            d.tenant,
                            "name",
                            d.name,
                            "installation",
                            installation));
            m.retryApplications();
            changed();
            return ready;
        } finally {
            runtimeGate.unlock();
        }
    }

    private synchronized void startRuntimeHeartbeat() {
        if (life.isClosed() || runtimeHeartbeat != null && !runtimeHeartbeat.isDone()) return;
        runtimeHeartbeat = timer.scheduleAtFixedRate(this::heartbeat, 15, 15, TimeUnit.SECONDS);
    }

    /** A WebSocket ping does not renew a Gateway Runtime's distinct 45-second lease. */
    private void heartbeat() {
        if (life.isClosed()) return;
        if (targets.isEmpty()) {
            synchronized (this) {
                if (targets.isEmpty() && runtimeHeartbeat != null) {
                    runtimeHeartbeat.cancel(false);
                    runtimeHeartbeat = null;
                }
            }
            return;
        }
        for (Target target : targets.values()) {
            if (!current(target) || pendingHeartbeats.putIfAbsent(target.runtime, target) != null) continue;
            try {
                runtimeHeartbeats.execute(() -> {
                    try { pingRuntime(target); }
                    finally { pendingHeartbeats.remove(target.runtime, target); }
                });
            } catch (RejectedExecutionException busy) {
                pendingHeartbeats.remove(target.runtime, target);
                // Queue pressure is not proof that the remote session was revoked.
                heartbeatDiagnostic(target, "HEARTBEAT_QUEUE_BUSY", "retain", "");
            }
        }
    }

    private void pingRuntime(Target target) {
        if (life.isClosed() || !current(target)) return;
        String requestId = UUID.randomUUID().toString();
        try (CallContext ctx = CallContext.withTimeout(java.time.Duration.ofSeconds(10))) {
            JsonNode reply = envelope(ctx, target, "ping", Json.object(), requestId, target.controlGeneration);
            if (!reply.path("alive").isBoolean() || !reply.path("alive").asBoolean())
                throw new BusinessException("PROTOCOL_ERROR", "unknown");
        } catch (RuntimeException failure) {
            if (life.isClosed() || !current(target)) return;
            BusinessException error = failure instanceof BusinessException ? (BusinessException) failure : null;
            // Uncertain admission/waits retain the original owner for receipt reconciliation.
            // Only a confirmed remote rejection retires this exact Target; it never replays a call.
            boolean retire = error != null && "confirmed".equals(error.getOutcome())
                    && Arrays.asList("REMOTE_ERROR", "REMOTE_HANDLER_NOT_FOUND", "NOT_FOUND", "FORBIDDEN", "UNAUTHENTICATED")
                            .contains(error.getCode());
            if (retire && targets.remove(target.runtime, target)) changed();
            heartbeatDiagnostic(target, error == null ? "HEARTBEAT_FAILED" : error.getCode(), retire ? "retire" : "retain", requestId);
        }
    }

    private void heartbeatDiagnostic(Target target, String code, String action, String requestId) {
        if (heartbeatFailureReports.getAndIncrement() >= 120) return;
        // Closed fields only; no error text, body, credentials, remote session ID or target name.
        Set<String> known = new HashSet<>(Arrays.asList("REMOTE_ERROR", "REMOTE_HANDLER_NOT_FOUND", "NOT_FOUND", "FORBIDDEN", "UNAUTHENTICATED",
                "RESPONSE_TIMEOUT", "ACCEPT_TIMEOUT", "BUSY", "REQUEST_IN_PROGRESS", "TIMEOUT", "CANCELLED", "LOCAL_OFFLINE", "PROTOCOL_ERROR",
                "HEARTBEAT_QUEUE_BUSY", "HEARTBEAT_FAILED"));
        Map<String,Object> event = new LinkedHashMap<>();
        event.put("runtimeSHA256", hash(Json.tree(target.runtime)));
        event.put("code", known.contains(code) ? code : "HEARTBEAT_FAILED");
        event.put("action", action);
        if (!requestId.isEmpty()) event.put("requestId", requestId);
        event.put("connectionGeneration", target.controlGeneration);
        try { config.getLogger().warn("mindcenter.runtime_heartbeat", Collections.unmodifiableMap(event)); }
        catch (RuntimeException ignored) { }
    }

    private JsonNode envelope(CallContext ctx, Target t, String op, JsonNode payload, String id) {
        return envelope(ctx, t, op, payload, id, 0);
    }

    private JsonNode envelope(CallContext ctx, Target t, String op, JsonNode payload, String id, long expectedGeneration) {
        Messaging m = messaging(ctx);
        return m.relayRequest(
                ctx,
                t.machine,
                object(
                        "protocol",
                        "gateway.cascade.relay.v1",
                        "sessionId",
                        t.session,
                        "op",
                        op,
                        "payload",
                        payload),
                id,
                expectedGeneration);
    }

    private JsonNode rpc(CallContext ctx, Target t, String method, JsonNode params, String id) {
        JsonNode reply =
                envelope(
                        ctx,
                        t,
                        "rpc",
                        object("jsonrpc", "2.0", "id", id, "method", method, "params", params),
                        id);
        if (!text(reply, "jsonrpc").equals("2.0") || !text(reply, "id").equals(id)) {
            throw new BusinessException("PROTOCOL_ERROR", "unknown");
        }
        if (reply.hasNonNull("error")) {
            if (reply.hasNonNull("result")) {
                throw error("PROTOCOL_ERROR");
            }
            JsonNode numericCode = reply.path("error").path("code");
            if (numericCode.isNumber()
                    && (numericCode.doubleValue() == -32603 || numericCode.doubleValue() == -32005)) {
                String uncertain = numericCode.doubleValue() == -32005
                        || text(reply.path("error").path("data"), "code").equals("timeout")
                        ? "TIMEOUT" : "OUTCOME_UNKNOWN";
                // A completed RPC error is not an authoritative no-effect result.
                // OperationService retains the original pending record for read-only lookup.
                throw new BusinessException(uncertain, "unknown", false, id);
            }
            String remote = text(reply.path("error").path("data"), "code"), code;
            switch (remote) {
                case "invalid_param":
                    code = "INVALID_ARGUMENT";
                    break;
                case "unauthorized":
                    code = "FORBIDDEN";
                    break;
                case "conflict":
                case "conversation_unavailable":
                    code = "CONFLICT";
                    break;
                case "not_found":
                case "conversation_not_found":
                    code = "NOT_FOUND";
                    break;
                case "cancelled":
                    code = "CANCELLED";
                    break;
                default:
                    code = "BUSINESS_REJECTED";
            }
            throw new BusinessException(code, "confirmed", false, id);
        }
        if (!reply.has("result")) {
            throw error("PROTOCOL_ERROR");
        }
        return reply.get("result").deepCopy();
    }

    public Target knownTarget(String runtime) {
        Target t = targets.get(runtime);
        return t != null && current(t) ? t : null;
    }

    public boolean current(Target target) {
        return !life.isClosed()
                && targets.get(target.runtime) == target
                && messaging != null
                && messaging.controlGeneration() == target.controlGeneration;
    }

    public JsonNode call(CallContext ctx, String runtime, String method, JsonNode params) {
        String[] override = wireOverride.get();
        return callWithId(
                ctx,
                runtime,
                method,
                params,
                override != null && override[0].equals(method)
                        ? override[1]
                        : UUID.randomUUID().toString());
    }

    public JsonNode callWithId(
            CallContext ctx, String runtime, String method, JsonNode params, String id) {
        Target t = runtime(ctx, runtime);
        String conversation = text(params, "conversationId");
        if (!conversation.isEmpty() && "gateway.sendMessage".equals(method)) {
            ConversationRef scope = new ConversationRef(); scope.runtimeId = runtime; scope.conversationId = conversation;
            activateConversation(ctx, scope);
        }
        try {
            operations.bindWire(id, method, params);
            JsonNode result = rpc(ctx, t, method, params, id);
            life.check();
            if (targets.get(runtime) != t) {
                throw new BusinessException("OUTCOME_UNKNOWN", "unknown");
            }
            return result;
        } catch (BusinessException e) {
            String code = e.getCode();
            if (code.equals("REMOTE_HANDLER_NOT_FOUND")) {
                code = "UNSUPPORTED";
            } else if (code.equals("REMOTE_ERROR")) {
                code = "BUSINESS_REJECTED";
            } else if (!Arrays.asList(
                            "INVALID_ARGUMENT",
                            "UNAUTHENTICATED",
                            "FORBIDDEN",
                            "CONFLICT",
                            "NOT_FOUND",
                            "CANCELLED",
                            "TIMEOUT",
                            "BUSINESS_REJECTED",
                            "UNSUPPORTED",
                            "CLIENT_CLOSED",
                            "STORAGE_UNAVAILABLE")
                    .contains(code)) {
                code = "OUTCOME_UNKNOWN";
            }
            throw new BusinessException(code, e.getOutcome(), e.isRetryable(), id);
        }
    }

    // Reuse the original replica for its exact active Target; provisional facts never outlive it.
    private final LinkedHashMap<Target,Replica> activeReplicas=new LinkedHashMap<>(16,0.75f,true);
    private final AtomicBoolean previewNotification=new AtomicBoolean();
    private synchronized Replica replica(Target t, boolean active) {
        Iterator<Map.Entry<Target,Replica>> old=activeReplicas.entrySet().iterator();
        while(old.hasNext()){Map.Entry<Target,Replica> e=old.next();if(!current(e.getKey())){e.getValue().clearPreviews();old.remove();}}
        if(active){Replica prior=activeReplicas.get(t);if(prior!=null)return prior;}
        Replica result=newReplica(t,active);
        if(active){activeReplicas.put(t,result);while(activeReplicas.size()>32){Iterator<Replica> oldest=activeReplicas.values().iterator();oldest.next().clearPreviews();oldest.remove();}}
        return result;
    }
    private Replica newReplica(Target t,boolean active) {
        Messaging m = messaging;
        return new Replica(
                database,
                m.state(),
                t.runtime,
                t.installation,
                t.machine,
                m::visible,
                () -> {
                    Target d = directory.get(t.runtime);
                    return !life.isClosed()
                            && d != null
                            && d.machine.equals(t.machine)
                            && d.tenant.equals(t.tenant)
                            && (!active || targets.get(t.runtime) == t);
                }, () -> current(t));
    }

    public Projector.View view(CallContext ctx, String runtime) {
        list(ctx);
        Target d = directory.get(runtime);
        if (d == null) {
            throw error("FORBIDDEN");
        }
        Messaging m = messaging(ctx);
        Target target = targets.get(runtime);
        if (target == null && m.verified()) {
            target = cached(runtime, d);
        }
        if (target == null) {
            target = runtime(ctx, runtime);
        }
        Replica replica = replica(target, targets.get(runtime) == target);
        List<JsonNode> rows = replica.rows();
        Projector.View view = Projector.project(runtime, rows);
        String phase = !m.ready() ? m.verified() ? "stale" : "initializing" : "ready";
        boolean own = false, synced = false;
        for (GroupSyncState state : m.groupStates()) {
            if (state.controllerUserId.equals(target.machine)) {
                own = true;
                synced |= state.state.equals("ready");
            }
        }
        if (m.ready() && (own && !synced || !own && !m.discoveryComplete())) {
            phase = "initializing";
        }
        NodeViews.enrich(view);
        NodeViews.enrichCapabilities(view, runtime, target.agents);
        view.projection =
                domain(
                        projection(phase, "partial", target.installation, replica.version(rows)),
                        "summaries",
                        target);
        life.check(ctx);
        return view;
    }

    private Target cached(String runtime, Target directory) {
        JsonNode value = database.get(messaging.state().scope, "runtime/" + runtime);
        if (value == null
                || !text(value, "machine").equals(directory.machine)
                || !text(value, "tenant").equals(directory.tenant)) {
            return null;
        }
        return new Target(
                runtime,
                directory.machine,
                directory.tenant,
                directory.name,
                text(value, "installation"),
                "",
                Json.array(),
                0);
    }

    public List<Projector.View> accountViews(CallContext ctx) {
        list(ctx);
        Messaging m = messaging(ctx);
        List<Projector.View> result = new ArrayList<>();
        if (!m.verified()) {
            return result;
        }
        for (Target d : directory.values()) {
            Target t = cached(d.runtime, d);
            if (t == null) {
                continue;
            }
            Replica replica = replica(t, false);
            List<JsonNode> rows = replica.rows();
            Projector.View view = Projector.project(t.runtime, rows);
            NodeViews.enrich(view);
            NodeViews.enrichCapabilities(view, t.runtime, t.agents);
            view.projection = projection("stale", "partial", t.installation, replica.version(rows));
            result.add(view);
        }
        return result;
    }

    public Target catalog(CallContext ctx, String runtime) {
        Target target = runtime(ctx, runtime);
        if (target.agentsLoaded) return target;
        Await.lock(ctx, runtimeGate, life);
        try {
            if (target.agentsLoaded) return target;
            JsonNode agents =
                    rpc(
                            ctx,
                            target,
                            "gateway.listAgents",
                            Json.object(),
                            UUID.randomUUID().toString());
            if (!agents.isArray()) agents = agents.path("agents");
            if (!agents.isArray() || !current(target)) throw error("SYNC_NOT_READY");
            target.agents = agents.deepCopy();
            target.agentsLoaded = true;
            changed();
            return target;
        } finally {
            runtimeGate.unlock();
        }
    }

    void activateConversation(CallContext ctx, ConversationRef ref) {
        Messaging messages = messaging(ctx);
        if (config.isWaitForAllGroups()) return;
        Target known = targets.get(ref.runtimeId);
        Target authorized = directory.get(ref.runtimeId);
        if (known == null && authorized != null && messages.verified()) known = cached(ref.runtimeId, authorized);
        if (known != null) {
            int matches = 0;
            boolean ready = false;
            for (GroupSyncState state : messages.groupStates()) {
                if (state.controllerUserId.equals(known.machine) && state.conversationId.equals(ref.conversationId)) {
                    matches++;
                    ready = "ready".equals(state.state) && !state.hasUpdates && messages.visible(state.groupId, ref.conversationId);
                }
            }
            if (config.isScopedReadiness()
                    ? messages.conversationReady(known.machine, ref.conversationId, messages.groupConnectionGeneration())
                    : matches == 1 && ready) return;
            if (!targets.containsKey(ref.runtimeId)) {
                for (Conversation cached : view(ctx, ref.runtimeId).conversations) {
                    if (cached.conversationId.equals(ref.conversationId)) return;
                }
            }
        }
        if ((config.isScopedReadiness() ? !messages.groupConnected()
                : !"ready".equals(messages.linkState(false))) && messages.verified()) return;
        Target target = runtime(ctx, ref.runtimeId);
        String key = hash(Json.tree(Arrays.asList(ref.runtimeId, ref.conversationId, target.installation)));
        JsonNode group = conversationBindings.get(key);
        boolean complete = false;
        if (group != null && messages.visible(text(group, "groupId"), ref.conversationId)) {
            for (GroupSyncState state : messages.groupStates()) {
                if (state.groupId.equals(text(group, "groupId")) && state.controllerUserId.equals(target.machine)
                        && state.conversationId.equals(ref.conversationId) && "ready".equals(state.state) && !state.hasUpdates) complete = true;
            }
        }
        if (config.isScopedReadiness()) complete = messages.conversationReady(
                target.machine, ref.conversationId, messages.groupConnectionGeneration());
        if (!complete) {
            group = messages.resolveConversation(ctx, ref.conversationId, target.machine);
            messages.sync(ctx, text(group, "groupId"));
            if (!current(target)) throw error("FORBIDDEN");
            if (conversationBindings.size() >= 256) conversationBindings.clear();
            conversationBindings.put(key, group.deepCopy());
        }
    }

    public Projector.View conversationView(CallContext ctx, ConversationRef ref) {
        activateConversation(ctx, ref);
        Messaging messages = messaging(ctx);
        long groupConnection = messages.groupConnectionGeneration();
        Projector.View result = view(ctx, ref.runtimeId);
        if (config.isScopedReadiness()) {
            result.projection.readinessDomain = "conversation";
            Target target = targets.get(ref.runtimeId);
            boolean control = target != null && current(target);
            result.projection.controlReady = control;
            boolean selected = control && messages.conversationReady(
                    target.machine, ref.conversationId, groupConnection);
            // Aggregate/hot-group readiness does not own a selected conversation.
            // Conversely, control readiness alone cannot upgrade stale group data.
            result.projection.phase = selected ? "ready"
                    : !control || !messages.groupConnected() ? "stale" : "initializing";
        }
        return result;
    }

    private Projection domain(Projection projection, String name, Target target) {
        if (config.isScopedReadiness()) {
            projection.readinessDomain = name;
            projection.controlReady = current(target);
        }
        return projection;
    }

    public Snapshot<List<Agent>> agents(CallContext ctx, String runtime) {
        Target target = catalog(ctx, runtime);
        List<Agent> result = new ArrayList<>();
        for (JsonNode row : target.agents) {
            String id = text(row, "id");
            if (id.isEmpty()) {
                throw error("PROTOCOL_ERROR");
            }
            boolean primary = text(row.path("routing"), "role").equals("primary");
            if (Arrays.asList("gateway", "hook").contains(text(row, "type"))
                    || !text(row, "subAgentId").isEmpty()
                    || text(row, "bizType").equals("builtin") && !primary) {
                continue;
            }
            Agent a = new Agent();
            a.runtimeId = runtime;
            a.agentId = id;
            a.name = fallback(first(row, "displayName", "name"), id);
            a.enabled = row.path("enabled").asBoolean();
            a.availability =
                    row.path("available").isBoolean()
                            ? row.path("available").asBoolean() ? "available" : "unavailable"
                            : "unknown";
            a.presentation =
                    Json.convert(
                            object(
                                    "productId",
                                    fallback(text(row, "productId"), text(row, "slug")),
                                    "instanceLabel",
                                    fallback(text(row, "name"), id),
                                    "source",
                                    "instance"),
                            AgentPresentation.class);
            a.category = primary ? "primary" : "agent";
            a.probeStatus = text(row, "probeStatus");
            a.revision = "0";
            a.capabilities = new AgentCapabilities();
            a.capabilities.cancel = Projector.capability(true);
            a.capabilities.group =
                    Projector.capability(
                            primary && a.enabled && a.availability.equals("available"));
            a.capabilities.modelConfig = Projector.capability(false);
            result.add(a);
        }
        return snapshot(
                result,
                domain(projection("ready", "partial", target.installation, "0"), "agents", target));
    }

    public Snapshot<List<Model>> models(CallContext ctx, AgentRef ref) {
        Target target = runtime(ctx, ref.runtimeId);
        Map<String, String> p = new LinkedHashMap<>();
        p.put("RuntimeId", ref.runtimeId);
        p.put("DataType", "agent.models");
        p.put("MaxSchemaVersion", "1");
        JsonNode data = auth.call(ctx, "GetRuntimeData", p).path("Data");
        if (!text(data, "RuntimeId").equals(ref.runtimeId)
                || !text(data, "DataType").equals("agent.models")
                || !text(data, "SchemaVersion").equals("1")) {
            throw error("PROTOCOL_ERROR");
        }
        JsonNode payload = parse(data.get("Payload"));
        if (!text(payload, "schemaVersion").equals("1")
                || !text(payload, "dataType").equals("agent.models")
                || !payload.path("models").isArray()) {
            throw error("PROTOCOL_ERROR");
        }
        String version = uint(data.get("DataVersion"));
        Set<String> seen = new HashSet<>();
        List<Model> result = new ArrayList<>();
        for (JsonNode model : payload.path("models")) {
            if (!text(model, "agentId").equals(ref.agentId)) {
                continue;
            }
            String id = text(model, "modelId"), provider = text(model, "provider");
            if (id.isEmpty()) {
                throw error("PROTOCOL_ERROR");
            }
            if (!provider.isEmpty() && !id.startsWith(provider + "/")) {
                id = provider + "/" + id;
            }
            if (seen.add(id)) {
                Model m = new Model();
                m.modelId = id;
                m.name = fallback(text(model, "name"), id);
                m.available = model.path("enabled").asBoolean();
                m.revision = version;
                m.providerName = provider;
                if (model.path("isPrimary").isBoolean())
                    m.isDefault = model.path("isPrimary").asBoolean();
                result.add(m);
            }
        }
        return snapshot(
                result,
                domain(
                        projection("ready", "partial", target.installation, version),
                        "models",
                        target));
    }

    public <T> Subscription observe(
            CallContext context,
            Function<CallContext, Snapshot<T>> query,
            com.aliyun.wuying.sdk.model.SubscriptionListener<T> observer) {
        return observe(context, query, observer, null);
    }

    public <T> Subscription observeReceipt(
            CallContext context,
            Function<CallContext, Snapshot<T>> query,
            com.aliyun.wuying.sdk.model.SubscriptionListener<T> observer,
            java.util.function.Predicate<T> terminal) {
        return observe(context, query, observer, terminal);
    }

    private <T> Subscription observe(
            CallContext context,
            Function<CallContext, Snapshot<T>> query,
            com.aliyun.wuying.sdk.model.SubscriptionListener<T> observer,
            java.util.function.Predicate<T> terminal) {
        requireUser(context);
        if (observer == null) {
            throw error("INVALID_ARGUMENT");
        }
        if (!callbackSlots.tryAcquire()) {
            throw error("OVERLOADED");
        }
        final class Watch implements Subscription, Runnable {
            final AtomicBoolean stopped = new AtomicBoolean(),
                    busy = new AtomicBoolean(),
                    dirty = new AtomicBoolean();
            String prior = "";
            long receiptDelay = 1000;
            volatile ScheduledFuture<?> tick, expiry;
            volatile AutoCloseable cancel;
            final ThreadPoolExecutor callback =
                    new ThreadPoolExecutor(
                            0,
                            1,
                            30,
                            TimeUnit.SECONDS,
                            new ArrayBlockingQueue<>(1),
                            r -> thread(r, "subscription"),
                            new ThreadPoolExecutor.AbortPolicy()) {
                        @Override
                        protected void terminated() {
                            callbackSlots.release();
                        }
                    };

            public void run() {
                if (stopped.get()
                        || life.isClosed()
                        || context.isCancelled()
                        || context.remainingNanos() == 0) {
                    unsubscribe();
                    return;
                }
                dirty.set(true);
                if (!busy.compareAndSet(false, true)) {
                    return;
                }
                dirty.set(false);
                submit(context, query)
                        .whenComplete(
                                (snapshot, failure) -> {
                                    try {
                                        callback.execute(
                                                () -> {
                                                    try {
                                                        if (stopped.get()
                                                                || life.isClosed()
                                                                || context.isCancelled()) {
                                                            return;
                                                        }
                                                        if (failure != null) {
                                                            observer.onError(unwrap(failure));
                                                            if (terminal != null) unsubscribe();
                                                        } else {
                                                            String hash =
                                                                    Values.hash(
                                                                            Json.tree(snapshot));
                                                            if (!hash.equals(prior)) {
                                                                prior = hash;
                                                                observer.onSnapshot(snapshot);
                                                            }
                                                            if (terminal != null
                                                                    && terminal.test(snapshot.data))
                                                                unsubscribe();
                                                        }
                                                    } catch (RuntimeException ignored) {
                                                        unsubscribe();
                                                    } finally {
                                                        busy.set(false);
                                                        if (dirty.getAndSet(false)
                                                                && !stopped.get()) {
                                                            run();
                                                        } else if (terminal != null
                                                                && !stopped.get()) {
                                                            if (tick != null) tick.cancel(false);
                                                            tick =
                                                                    timer.schedule(
                                                                            this,
                                                                            receiptDelay,
                                                                            TimeUnit.MILLISECONDS);
                                                            receiptDelay =
                                                                    Math.min(
                                                                            30000,
                                                                            receiptDelay * 2);
                                                        }
                                                    }
                                                });
                                    } catch (RejectedExecutionException e) {
                                        busy.set(false);
                                        unsubscribe();
                                    }
                                });
            }

            public void unsubscribe() {
                if (stopped.compareAndSet(false, true)) {
                    observers.remove(this);
                    callback.shutdownNow();
                }
                if (tick != null) {
                    tick.cancel(false);
                }
                if (expiry != null) {
                    expiry.cancel(false);
                }
                if (cancel != null) {
                    try {
                        cancel.close();
                    } catch (Exception ignored) {
                    }
                }
            }
        }
        Watch watch = new Watch();
        observers.add(watch);
        try {
            watch.cancel = context.onCancel(watch::unsubscribe);
            if (terminal == null)
                watch.tick = timer.scheduleWithFixedDelay(watch, 30, 30, TimeUnit.SECONDS);
            watch.expiry =
                    timer.schedule(
                            watch::unsubscribe, context.remainingNanos(), TimeUnit.NANOSECONDS);
            if (watch.stopped.get()) {
                watch.unsubscribe();
            } else {
                watch.run();
            }
            return watch;
        } catch (RuntimeException e) {
            watch.unsubscribe();
            throw error(life.isClosed() ? "CLIENT_CLOSED" : "OVERLOADED");
        }
    }

    public void changed() {
        if (life.isClosed()) {
            return;
        }
        Messaging m = messaging;
        if (m != null && !m.relayConnected()) {
            targets.clear();
        }
        for (Runnable observer : observers) {
            observer.run();
        }
    }

    public static BusinessException unwrap(Throwable e) {
        while (e instanceof CompletionException || e instanceof ExecutionException) {
            e = e.getCause();
        }
        return e instanceof BusinessException ? (BusinessException) e : error("PROTOCOL_ERROR");
    }

    private final Set<BiConsumer<JsonNode, JsonNode>> streamHandlers =
            ConcurrentHashMap.newKeySet();

    private void forwardStream(CallContext ctx, JsonNode group, JsonNode packet) {
        if (!packet.has("stream") && !text(packet, "type").equals("lifecycle")) {
            return;
        }
        Messaging m=messaging;
        try{if(m!=null&&packet.has("stream")){
            Target selected=null;
            for(Target t:targets.values())if(current(t)&&t.machine.equals(text(packet,"senderUserId"))&&t.machine.equals(text(group,"controllerUserId"))){if(selected!=null){selected=null;break;}selected=t;}
            if(selected!=null&&m.currentMembership(text(group,"groupId"),com.aliyun.wuying.sdk.internal.store.MessageState.seq(group.get("membershipGeneration")),m.groupConnectionGeneration())
                    &&replica(selected,true).preview(group,packet)&&previewNotification.compareAndSet(false,true)){
                try{timer.schedule(()->{previewNotification.set(false);changed();},50,TimeUnit.MILLISECONDS);}catch(RejectedExecutionException closed){previewNotification.set(false);}
            }
        }}catch(RuntimeException ignored){/* Provisional display cannot disrupt the existing stream consumers. */}
        for (BiConsumer<JsonNode, JsonNode> handler : streamHandlers) {
            try {
                handler.accept(group.deepCopy(), packet.deepCopy());
            } catch (RuntimeException ignored) {
            }
        }
    }

    public Subscription streams(BiConsumer<JsonNode, JsonNode> handler) {
        check();
        if (handler == null) {
            throw error("INVALID_ARGUMENT");
        }
        if (!config.isStreamingEnabled()) {
            throw error("UNSUPPORTED_VERSION");
        }
        synchronized (streamHandlers) {
            if (streamHandlers.size() >= 128) {
                throw error("OVERLOADED");
            }
            streamHandlers.add(handler);
        }
        return () -> streamHandlers.remove(handler);
    }

    @Override
    public void close() {
        life.close();
        agentIm.close();
        conversationBindings.clear();
        synchronized(this){for(Replica replica:activeReplicas.values())replica.clearPreviews();activeReplicas.clear();}
        processes.close();
        presentations.clear();
        Messaging m = messaging;
        if (m != null) {
            m.close();
        }
        for (Runnable observer : observers) {
            ((Subscription) observer).unsubscribe();
        }
        observers.clear();
        streamHandlers.clear();
        calls.shutdownNow();
        timer.shutdownNow();
        runtimeHeartbeats.shutdownNow();
        pendingHeartbeats.clear();
        if (http != null) http.close();
        if (database != null) database.close();
    }
}
