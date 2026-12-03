package com.aliyun.wuying.sdk.internal.transport;

import static com.aliyun.wuying.sdk.internal.protocol.JsonValues.*;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.Lifetime;
import com.aliyun.wuying.sdk.internal.protocol.*;
import com.aliyun.wuying.sdk.internal.store.*;
import com.aliyun.wuying.sdk.model.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;

import java.math.BigInteger;
import java.util.*;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.*;

/**
 * Metadata-only directory paging and crash-replayable incremental changes, independent of
 * history/Ready.
 */
final class GroupDirectory implements AutoCloseable {
    interface Listener {
        void cached(CallContext c, JsonNode group, long generation);

        void removed(CallContext c, String id, BigInteger member, long generation);

        void synchronize(String id, long generation);
    }

    private final DirectoryRequests requests;
    private final JsonStore db;
    private final MessageState state;
    private final LongSupplier generation;
    private final Lifetime life;
    private final Listener listener;
    private final long reconcileMs;
    private final ReentrantLock task = new ReentrantLock();

    GroupDirectory(
            DirectoryRequests requests,
            JsonStore db,
            MessageState state,
            LongSupplier generation,
            Lifetime life,
            Listener listener,
            long reconcileMs) {
        this.requests = requests;
        this.db = db;
        this.state = state;
        this.generation = generation;
        this.life = life;
        this.listener = listener;
        this.reconcileMs = reconcileMs;
    }

    private static void require(boolean value) {
        if (!value) throw new BusinessException("PROTOCOL_ERROR", "not_started");
    }

    private void check(CallContext c, long expected) {
        life.check(c);
        if (expected == 0 || generation.getAsLong() != expected)
            throw new BusinessException("LOCAL_OFFLINE", "unknown");
    }

    private List<JsonNode> groups(JsonNode raw) {
        require(raw.isArray());
        Set<String> seen = new HashSet<>();
        List<JsonNode> result = new ArrayList<>();
        for (JsonNode row : raw) {
            String id = text(row, "groupId");
            require(
                    row.isObject()
                            && AgMessageCodec.group(id)
                            && seen.add(id)
                            && !text(row, "controllerUserId").isEmpty()
                            && !text(row, "conversationId").isEmpty()
                            && text(row, "status").equals("ready")
                            && MessageState.seq(row.get("membershipGeneration")).signum() > 0
                            && MessageState.seq(row.get("membershipGeneration"))
                                            .compareTo(Json.SAFE_INTEGER)
                                    <= 0);
            for (String key :
                    new String[] {"joinedAfterSeq", "persistedSeq", "memberRevision", "joinedAtMs"})
                MessageState.seq(row.get(key));
            result.add(row.deepCopy());
        }
        return result;
    }

    /** Owner-authorized CID-first locator; controller is only an ambiguity tie-breaker. */
    JsonNode resolve(CallContext c, String conversation, String controller) {
        if (conversation == null || conversation.isEmpty() || conversation.length() > 256
                || controller != null && (controller.isEmpty() || controller.length() > 256))
            throw new BusinessException("INVALID_ARGUMENT", "not_started");
        long gen = generation.getAsLong();
        ObjectNode query = object("conversationId", conversation);
        if (controller != null) query.put("controllerUserId", controller);
        JsonNode result = requests.call(c, "resolve_virtual_group_v1", query, false);
        check(c, gen);
        List<JsonNode> rows = groups(Json.array().add(result));
        require(rows.size() == 1 && text(rows.get(0), "conversationId").equals(conversation));
        listener.cached(c, rows.get(0), gen);
        check(c, gen);
        return rows.get(0).deepCopy();
    }

    JsonNode page(CallContext c, ObjectNode query, boolean background) {
        long gen = generation.getAsLong();
        int limit = query.path("limit").asInt(50);
        require(limit >= 1 && limit <= 200);
        ObjectNode p = object("limit", limit);
        for (String key :
                new String[] {
                    "cursor", "controllerUserId", "controllerClientInstanceId", "conversationId"
                })
            if (query.hasNonNull(key)) {
                require(
                        query.get(key).isTextual()
                                && !text(query, key).isEmpty()
                                && text(query, key).length() <= 512);
                p.set(key, query.get(key));
            }
        if (p.has("conversationId") && !p.has("controllerUserId"))
            throw new BusinessException("INVALID_ARGUMENT", "not_started");
        JsonNode reply = requests.call(c, "list_virtual_groups_v1", p, background);
        check(c, gen);
        List<JsonNode> rows = groups(reply.path("groups"));
        require(
                rows.size() <= limit
                        && reply.path("more").isBoolean()
                        && reply.path("nextCursor").isTextual()
                        && (!reply.path("more").asBoolean()
                                || !text(reply, "nextCursor").isEmpty()
                                        && !text(reply, "nextCursor")
                                                .equals(text(query, "cursor"))));
        for (JsonNode row : rows) {
            require(
                    !p.has("controllerUserId")
                            || text(row, "controllerUserId").equals(text(p, "controllerUserId")));
            require(
                    !p.has("conversationId")
                            || text(row, "conversationId").equals(text(p, "conversationId")));
            listener.cached(c, row, gen);
        }
        return object(
                "groups",
                rows,
                "nextCursor",
                text(reply, "nextCursor").isEmpty() ? null : text(reply, "nextCursor"),
                "hasMore",
                reply.path("more").asBoolean());
    }

    JsonNode batch(CallContext c, List<String> ids, boolean background) {
        if (ids == null
                || ids.isEmpty()
                || ids.size() > 50
                || new HashSet<>(ids).size() != ids.size())
            throw new BusinessException("INVALID_ARGUMENT", "not_started");
        for (String id : ids)
            if (!AgMessageCodec.group(id))
                throw new BusinessException("INVALID_ARGUMENT", "not_started");
        long gen = generation.getAsLong();
        JsonNode reply =
                requests.call(c, "get_virtual_groups_v1", object("groupIds", ids), background);
        check(c, gen);
        List<JsonNode> rows = groups(reply.path("groups"));
        require(reply.path("unavailable").isArray());
        Set<String> seen = new HashSet<>();
        for (JsonNode row : rows) {
            require(ids.contains(text(row, "groupId")) && seen.add(text(row, "groupId")));
        }
        for (JsonNode item : reply.path("unavailable")) {
            String id = text(item, "groupId");
            require(ids.contains(id) && seen.add(id) && !text(item, "code").isEmpty());
        }
        require(seen.size() == ids.size());
        for (JsonNode row : rows) listener.cached(c, row, gen);
        return object("groups", rows, "unavailable", reply.path("unavailable"));
    }

    JsonNode changes(CallContext c, ObjectNode query, boolean background) {
        int limit = query.path("limit").asInt(100);
        if (limit < 1 || limit > 200)
            throw new BusinessException("INVALID_ARGUMENT", "not_started");
        long gen = generation.getAsLong();
        ObjectNode p = object("limit", limit);
        for (String key : new String[] {"cursor"})
            if (query.hasNonNull(key)) p.set(key, query.get(key));
        JsonNode result = requests.call(c, "list_group_changes_v1", p, background);
        check(c, gen);
        require(
                result.path("changes").isArray()
                        && result.path("changes").size() <= limit
                        && result.path("more").isBoolean()
                        && result.path("resetRequired").isBoolean()
                        && result.path("serverTimeMs").isIntegralNumber()
                        && result.path("serverTimeMs").asLong() >= 0
                        && !text(result, "nextCursor").isEmpty());
        require(
                !result.path("more").asBoolean()
                        || !text(result, "nextCursor").equals(text(p, "cursor")));
        require(
                !result.path("resetRequired").asBoolean()
                        || result.path("changes").size() == 0 && !result.path("more").asBoolean());
        for (JsonNode change : result.path("changes")) {
            require(
                    text(change, "t").equals("group_changed")
                            && AgMessageCodec.group(text(change, "groupId"))
                            && Arrays.asList("joined", "removed", "closed")
                                    .contains(text(change, "event"))
                            && MessageState.seq(change.get("membershipGeneration")).signum() > 0
                            && MessageState.seq(change.get("memberRevision")).signum() > 0);
            MessageState.seq(change.get("joinedAtMs"));
        }
        return result.deepCopy();
    }

    void poll(CallContext c) {
        if (!task.tryLock()) return;
        try {
            long gen = generation.getAsLong();
            check(c, gen);
            JsonNode saved = db.get(state.scope, "directory/v1/state");
            ObjectNode checkpoint =
                    saved == null
                            ? object(
                                    "cursor",
                                    "",
                                    "bootstrapTime",
                                    System.currentTimeMillis(),
                                    "reconciledAt",
                                    System.currentTimeMillis())
                            : (ObjectNode) saved.deepCopy();
            JsonNode pending = db.get(state.scope, "directory/v1/pending");
            for (int pages = 0; pages < 100; pages++) {
                JsonNode page =
                        pending != null
                                ? pending
                                : changes(
                                        c,
                                        text(checkpoint, "cursor").isEmpty()
                                                ? object("limit", 100)
                                                : object(
                                                        "cursor",
                                                        checkpoint.path("cursor"),
                                                        "limit",
                                                        100),
                                        true);
                if (text(checkpoint, "cursor").isEmpty())
                    checkpoint.put("bootstrapTime", page.path("serverTimeMs").asLong());
                db.put(state.scope, "directory/v1/pending", page);
                check(c, gen);
                if (page.path("resetRequired").asBoolean()) reconcile(c, gen, checkpoint);
                else apply(c, gen, page);
                checkpoint.put("cursor", text(page, "nextCursor"));
                ObjectNode next = checkpoint.deepCopy();
                db.transaction(
                        c,
                        tx -> {
                            check(c, gen);
                            tx.put(state.scope, "directory/v1/state", next);
                            tx.remove(state.scope, "directory/v1/pending");
                            return null;
                        });
                pending = null;
                if (!page.path("more").asBoolean()) break;
            }
            if (System.currentTimeMillis() - checkpoint.path("reconciledAt").asLong() > reconcileMs)
                reconcile(c, gen, checkpoint);
            for (Map.Entry<String, JsonNode> e :
                    db.scan(state.scope, "directory/v1/needsync/").entrySet()) {
                String id = e.getKey().substring("directory/v1/needsync/".length());
                JsonNode group = state.group(id);
                if (group != null
                        && group.path("visible").asBoolean()
                        && MessageState.seq(group.get("membershipGeneration"))
                                .equals(MessageState.seq(e.getValue())))
                    listener.synchronize(id, gen);
            }
        } finally {
            task.unlock();
        }
    }

    private void apply(CallContext c, long gen, JsonNode page) {
        for (JsonNode change : page.path("changes")) {
            check(c, gen);
            String id = text(change, "groupId");
            BigInteger member = MessageState.seq(change.get("membershipGeneration"));
            if (!text(change, "event").equals("joined")) {
                listener.removed(c, id, member, gen);
                db.transaction(
                        c,
                        tx -> {
                            JsonNode old = tx.get(state.scope, "directory/v1/needsync/" + id);
                            if (old != null && MessageState.seq(old).compareTo(member) <= 0)
                                tx.remove(state.scope, "directory/v1/needsync/" + id);
                            return null;
                        });
                continue;
            }
            JsonNode result = batch(c, Collections.singletonList(id), true);
            if (result.path("groups").size() != 1) continue;
            JsonNode group = result.path("groups").get(0);
            if (MessageState.seq(group.get("membershipGeneration")).compareTo(member) < 0)
                throw new BusinessException("SYNC_NOT_READY", "not_started");
            db.put(state.scope, "directory/v1/needsync/" + id, group.path("membershipGeneration"));
            listener.synchronize(id, gen);
        }
    }

    private void reconcile(CallContext c, long gen, ObjectNode checkpoint) {
        Map<String, JsonNode> all = new LinkedHashMap<>();
        Set<String> cursors = new HashSet<>();
        String cursor = null;
        for (int pages = 0; pages < 10000; pages++) {
            ObjectNode query = object("limit", 100);
            if (cursor != null) query.put("cursor", cursor);
            JsonNode result = page(c, query, true);
            for (JsonNode row : result.path("groups")) {
                String id = text(row, "groupId");
                require(all.put(id, row) == null);
            }
            if (!result.path("hasMore").asBoolean()) break;
            cursor = text(result, "nextCursor");
            require(cursors.add(cursor) && pages < 9999);
        }
        check(c, gen);
        JsonNode previous = db.get(state.scope, "directory/v1/baseline");
        for (JsonNode row : all.values()) {
            JsonNode old = previous == null ? null : previous.get(text(row, "groupId"));
            boolean newer =
                    old != null
                                    && MessageState.seq(row.get("membershipGeneration"))
                                                    .compareTo(
                                                            MessageState.seq(
                                                                    old.get(
                                                                            "membershipGeneration")))
                                            > 0
                            || old == null
                                    && row.path("joinedAtMs").asLong()
                                            >= checkpoint.path("bootstrapTime").asLong();
            if (newer) {
                db.put(
                        state.scope,
                        "directory/v1/needsync/" + text(row, "groupId"),
                        row.path("membershipGeneration"));
                listener.synchronize(text(row, "groupId"), gen);
            }
        }
        for (JsonNode old : state.groups().values())
            if (old.path("visible").asBoolean() && !all.containsKey(text(old, "groupId")))
                listener.removed(
                        c,
                        text(old, "groupId"),
                        MessageState.seq(old.get("membershipGeneration")),
                        gen);
        ObjectNode baseline = Json.object();
        all.forEach(baseline::set);
        checkpoint.put("reconciledAt", System.currentTimeMillis());
        db.transaction(
                c,
                tx -> {
                    check(c, gen);
                    tx.put(state.scope, "directory/v1/baseline", baseline);
                    tx.put(state.scope, "directory/v1/state", checkpoint);
                    return null;
                });
    }

    public void close() {
        requests.close();
    }
}
