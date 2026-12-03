package com.aliyun.wuying.demo;

import com.aliyun.wuying.sdk.*;
import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.*;
import java.io.*;
import java.lang.reflect.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;

/** Bounded stdio transport over public JVM SDK Managers, never a second business owner. */
public final class NativeHost {
  private static final ObjectMapper JSON = new ObjectMapper();
  private static final int MAX = 24 * 1024 * 1024;
  private final Map<String, Object> managers = new HashMap<>();
  private final Map<String, Method> methods = new HashMap<>();
  private final Map<String, CallContext> active = new ConcurrentHashMap<>();
  private final Set<String> allowed = new HashSet<>();
  private final ExecutorService executor =
      new ThreadPoolExecutor(0, 64, 30, TimeUnit.SECONDS, new SynchronousQueue<>());
  private WuyingClient client;

  private synchronized void send(Object value) {
    try {
      byte[] bytes = JSON.writeValueAsBytes(value);
      if (bytes.length > MAX) throw new IOException();
      System.out.write(bytes);
      System.out.write('\n');
      System.out.flush();
    } catch (IOException error) {
      close();
    }
  }

  private static ObjectNode object(Object... pairs) {
    ObjectNode n = JSON.createObjectNode();
    for (int i = 0; i < pairs.length; i += 2)
      n.set((String) pairs[i], JSON.valueToTree(pairs[i + 1]));
    return n;
  }

  private void event(String id, String kind, Object data, boolean terminal) {
    send(
        object(
            "id",
            id,
            "event",
            object("kind", kind, "data", NativeWire.value(data), "terminal", terminal)));
  }

  private void fail(String id, Throwable error) {
    report(id, error, true);
  }

  private void report(String id, Throwable error, boolean terminal) {
    while ((error instanceof InvocationTargetException
            || error instanceof ExecutionException
            || error instanceof CompletionException)
        && error.getCause() != null) error = error.getCause();
    String site = "";
    for (StackTraceElement at : error.getStackTrace()) {
      String owner = at.getClassName();
      if (owner.startsWith("com.aliyun.wuying.sdk.")
          && !owner.endsWith(".Values")
          && !owner.endsWith(".JsonValues")) {
        site +=
            (site.isEmpty() ? "" : ";")
                + owner.substring(22)
                + "."
                + at.getMethodName()
                + ":"
                + at.getLineNumber();
        if (site.split(";").length >= 2) break;
      }
    }
    BusinessException b =
        error instanceof BusinessException
            ? (BusinessException) error
            : new BusinessException("SDK_ERROR", "unknown");
    send(
        object(
            "id",
            id,
            "event",
            object(
                "kind",
                "error",
                "terminal",
                terminal,
                "error",
                object(
                    "code",
                    b.getCode(),
                    "outcome",
                    b.getOutcome(),
                    "retryable",
                    b.isRetryable(),
                    "traceId",
                    b.getTraceId(),
                    "nativeLocation",
                    site,
                    "remoteCode",
                    safeRemoteCode(b.getRemoteCode())))));
  }

  static String safeRemoteCode(String code) {
    return code != null && code.matches("[A-Za-z0-9_.:-]{1,128}") ? code : null;
  }

  private static BusinessException invalid() {
    return new BusinessException("INVALID_ARGUMENT", "not_started");
  }

  private void initialize(JsonNode frame) throws Exception {
    if (client != null || !frame.path("id").asText().equals("init")) throw invalid();
    JsonNode cfg = frame.path("config");
    if (!cfg.isObject() || cfg.size() > 7) throw invalid();
    Set<String> keys =
        new HashSet<>(
            Arrays.asList(
                "authCode",
                "loginToken",
                "sessionId",
                "endUserId",
                "loginRegionId",
                "clientId",
                "streamingEnabled"));
    cfg.fieldNames()
        .forEachRemaining(
            k -> {
              if (!keys.contains(k)) throw invalid();
            });
    String directory = System.getenv("DEMO_DATA_DIR");
    if (directory == null) throw invalid();
    ClientOptions.Builder options = ClientOptions.builder();
    if (cfg.has("authCode")) options.authCode(cfg.get("authCode").asText());
    if (cfg.has("loginToken")) options.loginToken(cfg.get("loginToken").asText());
    if (cfg.has("sessionId")) options.sessionId(cfg.get("sessionId").asText());
    if (cfg.has("endUserId")) options.endUserId(cfg.get("endUserId").asText());
    if (cfg.has("loginRegionId")) options.loginRegionId(cfg.get("loginRegionId").asText());
    client =
        new WuyingClient(
            options.build(),
            SdkConfig.builder()
                .clientId(cfg.path("clientId").asText())
                .dataPath(Paths.get(directory, "sdk.db"))
                .readinessMode("scoped")
                .readyGroupLimit(1)
                .waitForAllGroups(false)
                .streamingEnabled(true)
                .build());
    try (InputStream in = NativeHost.class.getResourceAsStream("/native-api.json")) {
      if (in == null) throw invalid();
      for (JsonNode row : JSON.readTree(in).path("methods")) allowed.add(row.path("name").asText());
    }
    ArrayNode list = JSON.createArrayNode();
    CallContext ctx = CallContext.withTimeout(Duration.ofSeconds(30));
    for (String kind :
        Arrays.asList(
            "Agent", "Conversation", "Resource", "CloudAgent", "Skill", "Model", "Credit")) {
      Object manager =
          client
              .getClass()
              .getMethod("build" + kind + "Manager", CallContext.class)
              .invoke(client, ctx);
      String prefix = Character.toLowerCase(kind.charAt(0)) + kind.substring(1);
      managers.put(prefix, manager);
      for (Method method : manager.getClass().getMethods()) {
        String id = prefix + "." + method.getName();
        if (!allowed.contains(id)) continue;
        boolean hasContext = false, request = false, optionsArg = false;
        String mode = "call";
        for (Class<?> t : method.getParameterTypes()) {
          if (t == CallContext.class) hasContext = true;
          else if (t == MutationOptions.class) optionsArg = true;
          else if (t == com.aliyun.wuying.sdk.model.Observer.class) mode = "observe";
          else request = true;
        }
        if (!hasContext) continue;
        if (MessageStream.class.isAssignableFrom(method.getReturnType())) mode = "stream";
        Method previous = methods.get(id);
        if (previous != null && previous.getParameterCount() >= method.getParameterCount())
          continue;
        methods.put(id, method);
      }
    }
    for (Map.Entry<String, Method> item : methods.entrySet()) {
      String mode = "call";
      boolean request = false, optionsArg = false;
      for (Class<?> t : item.getValue().getParameterTypes())
        if (t == com.aliyun.wuying.sdk.model.Observer.class) mode = "observe";
        else if (t == MutationOptions.class) optionsArg = true;
        else if (t != CallContext.class) request = true;
      if (MessageStream.class.isAssignableFrom(item.getValue().getReturnType())) mode = "stream";
      list.add(
          object(
              "name",
              item.getKey(),
              "mode",
              mode,
              "request",
              request,
              "options",
              optionsArg,
              "data",
              item.getKey().equals("resource.stageAttachment")
                  || item.getKey().equals("resource.stageDraftAttachment")));
    }
    send(
        object(
            "id",
            "init",
            "type",
            "ready",
            "protocol",
            "agentshell-native-sdk-v1",
            "backend",
            "java",
            "manifest",
            object("schemaVersion", 1, "methods", list)));
  }

  private Object waitFor(Object value, CallContext ctx) throws Exception {
    return value instanceof CompletionStage
        ? ((CompletionStage<?>) value)
            .toCompletableFuture()
            .get(Math.max(1, ctx.remainingNanos()), TimeUnit.NANOSECONDS)
        : value;
  }

  private void start(JsonNode frame) {
    String id = frame.path("id").asText(), name = frame.path("method").asText();
    Method method = methods.get(name);
    int timeout = frame.path("timeoutMillis").asInt();
    boolean observing = method != null && method.getReturnType() == Subscription.class;
    if (method == null
        || id.isEmpty()
        || id.length() > 128
        || active.size() >= 64
        || !observing
            && (timeout < 1
                || timeout
                    > (method != null
                            && MessageStream.class.isAssignableFrom(method.getReturnType())
                        ? 3600000
                        : 600000))) {
      fail(id, invalid());
      return;
    }
    CallContext ctx =
        CallContext.withTimeout(Duration.ofMillis(observing ? Long.MAX_VALUE : timeout));
    if (active.putIfAbsent(id, ctx) != null) {
      ctx.close();
      fail(id, invalid());
      return;
    }
    try {
      executor.execute(
          () -> {
            AutoCloseable cleanup = null;
            try {
              JsonNode request = frame.path("envelope").path("request");
              if (request.isMissingNode()) request = JSON.createObjectNode();
              JsonNode opts = frame.path("envelope").path("options");
              Object[] args = new Object[method.getParameterCount()];
              Class<?>[] types = method.getParameterTypes();
              for (int i = 0; i < types.length; i++) {
                if (types[i] == CallContext.class) args[i] = ctx;
                else if (types[i] == MutationOptions.class)
                  args[i] =
                      opts.size() == 0
                          ? null
                          : JSON.treeToValue(opts.get(0), MutationOptions.class);
                else if (types[i] == com.aliyun.wuying.sdk.model.Observer.class)
                  args[i] =
                      new com.aliyun.wuying.sdk.model.Observer<Object>() {
                        public void onSnapshot(Snapshot<Object> snapshot) {
                          if (!ctx.isCancelled()) event(id, "snapshot", snapshot, false);
                        }

                        public void onError(BusinessException error) {
                          if (!ctx.isCancelled()) {
                            report(id, error, false);
                          }
                        }
                      };
                else {
                  args[i] =
                      JSON.convertValue(
                          request,
                          JSON.getTypeFactory()
                              .constructType(method.getGenericParameterTypes()[i]));
                  if (name.equals("resource.stageAttachment")
                      || name.equals("resource.stageDraftAttachment")) {
                    byte[] data = Base64.getDecoder().decode(frame.path("data").asText());
                    if (data.length < 1 || data.length > 10 * 1024 * 1024) throw invalid();
                    types[i].getField("data").set(args[i], data);
                  }
                }
              }
              Object value = method.invoke(managers.get(name.split("\\.")[0]), args);
              if (value instanceof Subscription) {
                cleanup = (Subscription) value;
                send(object("id", id, "type", "started"));
                while (!ctx.isCancelled()) Thread.sleep(100);
              } else if (value instanceof MessageStream) {
                MessageStream stream = (MessageStream) value;
                cleanup = stream;
                event(id, "accepted", waitFor(stream.accepted(), ctx), false);
                for (; ; ) {
                  Optional<?> next = (Optional<?>) waitFor(stream.next(ctx), ctx);
                  if (!next.isPresent()) break;
                  event(id, "chunk", next.get(), false);
                }
                event(id, "completed", waitFor(stream.result(), ctx), true);
              } else event(id, "result", waitFor(value, ctx), true);
            } catch (Throwable error) {
              if (!ctx.isCancelled()) fail(id, error);
            } finally {
              if (cleanup != null)
                try {
                  cleanup.close();
                } catch (Exception ignored) {
                }
              active.remove(id, ctx);
              ctx.close();
            }
          });
    } catch (RejectedExecutionException error) {
      active.remove(id, ctx);
      ctx.close();
      fail(id, new BusinessException("OVERLOADED", "not_started"));
    }
  }

  private void close() {
    for (CallContext ctx : active.values()) ctx.cancel();
    executor.shutdownNow();
    if (client != null) client.close();
  }

  public static void main(String[] args) throws Exception {
    NativeHost host = new NativeHost();
    Runtime.getRuntime().addShutdownHook(new Thread(host::close));
    try (Reader reader = new InputStreamReader(System.in, StandardCharsets.UTF_8)) {
      StringBuilder line = new StringBuilder();
      int ch;
      while ((ch = reader.read()) != -1) {
        if (ch != '\n') {
          if (line.length() >= MAX) break;
          line.append((char) ch);
          continue;
        }
        JsonNode frame = JSON.readTree(line.toString());
        line.setLength(0);
        String type = frame.path("type").asText();
        if (type.equals("init")) {
          try {
            host.initialize(frame);
          } catch (Throwable error) {
            host.fail("init", error);
            break;
          }
        } else if (type.equals("start") && host.client != null) host.start(frame);
        else if (type.equals("cancel")) {
          CallContext ctx = host.active.get(frame.path("id").asText());
          if (ctx != null) ctx.cancel();
        } else break;
      }
    } finally {
      host.close();
    }
  }
}
