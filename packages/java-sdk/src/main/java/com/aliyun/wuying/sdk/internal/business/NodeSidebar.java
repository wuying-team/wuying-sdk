package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.*;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;

import java.util.*;

/** Metadata-only sidebar indexes; they grant no execution/write authority. */
public final class NodeSidebar {
    private final BusinessService service;

    public NodeSidebar(BusinessService service) {
        this.service = service;
    }

    private static void filter(SidebarFilter r) {
        if (r.archive == null) r.archive = "";
        if (r.pin == null) r.pin = "";
        if (r.category == null) r.category = "";
        if (!r.archive.isEmpty() && !Arrays.asList("active", "archived", "all").contains(r.archive)
                || !r.pin.isEmpty() && !Arrays.asList("all", "pinned", "unpinned").contains(r.pin)
                || !r.category.isEmpty() && !r.category.equals("standard"))
            throw error("INVALID_ARGUMENT");
    }

    public Snapshot<Page<SidebarGroup>> groups(CallContext c, ConversationGroupQuery r) {
        filter(r);
        NodeQueries.one(r.dimension, "computer", "agent");
        for (String label : r.specialLabelMatches) NodeQueries.one(label, "group", "unknown");
        if (r.runtimeId != null && !r.runtimeId.isEmpty()) {
            JsonNode result = remote(c, r, "sidebarGroups");
            Page<SidebarGroup> page = new Page<>();
            for (JsonNode row : result.path("items"))
                page.items.add(Json.convert(row, SidebarGroup.class));
            page.nextCursor =
                    result.path("nextCursor").isNull() ? null : text(result, "nextCursor");
            return BusinessService.snapshot(page, projection(c, r.runtimeId, result));
        }
        List<Conversation> values = local(c, r);
        Map<String, ObjectNode> groups = new LinkedHashMap<>();
        for (Conversation value : values) {
            JsonNode p = Json.tree(value).path("presentation");
            String kind =
                    r.dimension.equals("computer")
                            ? "computer"
                            : value.mode.equals("group")
                                    ? "group"
                                    : text(p, "productId").isEmpty() ? "unknown" : "agent";
            String groupKey =
                    new String(
                            Json.bytes(
                                    r.dimension.equals("computer")
                                            ? Arrays.asList(
                                                    "sidebar-v1",
                                                    "computer",
                                                    fallback(
                                                            text(p, "environmentId"),
                                                            "runtime:" + value.runtimeId))
                                            : kind.equals("agent")
                                                    ? Arrays.asList(
                                                            "sidebar-v1",
                                                            "agent",
                                                            text(p, "productId"))
                                                    : Arrays.asList("sidebar-v1", kind)),
                            java.nio.charset.StandardCharsets.UTF_8);
            ObjectNode row = groups.get(groupKey);
            if (row == null) {
                row =
                        object(
                                "groupKey",
                                groupKey,
                                "kind",
                                kind,
                                "count",
                                0,
                                "countAccuracy",
                                "partial",
                                "lastActivityAt",
                                "0",
                                "runtimeId",
                                value.runtimeId);
                if (kind.equals("computer"))
                    row.put(
                            "displayName",
                            fallback(
                                    first(p, "environmentName", "environmentId"), value.runtimeId));
                if (kind.equals("agent")) row.put("productId", text(p, "productId"));
                groups.put(groupKey, row);
            }
            row.put("count", row.path("count").asInt() + 1);
            if (compare(value.lastActivityAt, text(row, "lastActivityAt")) > 0)
                row.put("lastActivityAt", value.lastActivityAt);
            if (!text(row, "runtimeId").equals(value.runtimeId)) row.remove("runtimeId");
        }
        List<SidebarGroup> out = new ArrayList<>();
        for (ObjectNode row : groups.values()) {
            String label = text(row, "kind");
            boolean named =
                    text(row, "displayName")
                            .toLowerCase(Locale.ROOT)
                            .contains(r.groupSearch.toLowerCase(Locale.ROOT));
            if (!r.groupSearch.isEmpty() && !named && !r.specialLabelMatches.contains(label))
                continue;
            out.add(Json.convert(row, SidebarGroup.class));
        }
        out.sort(
                (a, b) -> {
                    int cmp = compare(b.lastActivityAt, a.lastActivityAt);
                    return cmp == 0 ? a.groupKey.compareTo(b.groupKey) : cmp;
                });
        String version = hash(Json.tree(values));
        return BusinessService.snapshot(
                ConversationManagerPaging.page(
                        c, out, r, version, service.messaging(c).state().scope),
                BusinessService.projection("stale", "partial", "account", version));
    }

    public Snapshot<Page<Conversation>> rows(CallContext c, SidebarRowsQuery r) {
        filter(r);
        if (r.order != null && !r.order.isEmpty()) NodeQueries.one(r.order, "activity", "pinned");
        if (r.runtimeId != null && !r.runtimeId.isEmpty()) {
            JsonNode result = remote(c, r, "sidebarRows");
            Page<Conversation> page = new Page<>();
            for (JsonNode row : result.path("items"))
                page.items.add(Json.convert(row, Conversation.class));
            page.nextCursor =
                    result.path("nextCursor").isNull() ? null : text(result, "nextCursor");
            return BusinessService.snapshot(page, projection(c, r.runtimeId, result));
        }
        List<Conversation> rows = local(c, r);
        if (r.group != null) {
            String expected = r.group.groupKey;
            rows.removeIf(
                    row -> {
                        JsonNode p = Json.tree(row).path("presentation");
                        String kind =
                                row.mode.equals("group")
                                        ? "group"
                                        : text(p, "productId").isEmpty() ? "unknown" : "agent";
                        Object identity =
                                r.group.dimension.equals("computer")
                                        ? Arrays.asList(
                                                "sidebar-v1",
                                                "computer",
                                                fallback(
                                                        text(p, "environmentId"),
                                                        "runtime:" + row.runtimeId))
                                        : kind.equals("agent")
                                                ? Arrays.asList(
                                                        "sidebar-v1", "agent", text(p, "productId"))
                                                : Arrays.asList("sidebar-v1", kind);
                        return !new String(
                                        Json.bytes(identity),
                                        java.nio.charset.StandardCharsets.UTF_8)
                                .equals(expected);
                    });
        }
        sort(rows, "pinned".equals(r.order));
        String version = hash(Json.tree(rows));
        return BusinessService.snapshot(
                ConversationManagerPaging.page(
                        c, rows, r, version, service.messaging(c).state().scope),
                BusinessService.projection("stale", "partial", "account", version));
    }

    private List<Conversation> local(CallContext c, SidebarFilter r) {
        List<Conversation> values = new ArrayList<>();
        for (Projector.View view : service.accountViews(c))
            for (Conversation row : view.conversations) {
                JsonNode p = Json.tree(row).path("presentation");
                if (!p.path("visibleInSidebar").asBoolean()) continue;
                if (!r.archive.equals("all") && row.archived != r.archive.equals("archived"))
                    continue;
                if (!r.pin.isEmpty()
                        && !r.pin.equals("all")
                        && row.pinned != r.pin.equals("pinned")) continue;
                if (r.titleQuery != null
                        && !row.name
                                .toLowerCase(Locale.ROOT)
                                .contains(r.titleQuery.trim().toLowerCase(Locale.ROOT))) continue;
                values.add(row);
            }
        return values;
    }

    private JsonNode remote(CallContext c, SidebarFilter r, String kind) {
        boolean grouped = kind.equals("sidebarGroups");
        ObjectNode query = (ObjectNode) Json.tree(r);
        int count = query.path("limit").asInt();
        if (count <= 0) count = grouped ? 10 : 5;
        if (count > (grouped ? 50 : 100)) throw error("INVALID_ARGUMENT");
        if (!r.archive.isEmpty() && !r.archive.equals("active")
                || !r.pin.isEmpty() && !Arrays.asList("unpinned", "pinned").contains(r.pin))
            throw error("UNSUPPORTED");
        BusinessService.Target target = service.runtime(c, r.runtimeId);
        String scope = service.messaging(c).state().scope;
        ObjectNode identityQuery = query.deepCopy();
        identityQuery.remove("cursor");
        String identity =
                hash(
                        object(
                                "scope",
                                scope,
                                "runtime",
                                r.runtimeId,
                                "installation",
                                target.installation,
                                "query",
                                identityQuery));
        if (r.pin.equals("pinned")) {
            if (grouped || query.hasNonNull("group")) throw error("UNSUPPORTED");
            return pinned(c, (SidebarRowsQuery) r, count, identity);
        }
        String cursor = ConversationManagerPaging.unwrap(text(query, "cursor"), identity);
        String method = grouped ? "gateway.listSidebarGroups" : "gateway.listSidebarConversations";
        service.queries.advertised(c, r.runtimeId, method);
        ObjectNode p = object("dataScope", "local_root", "limit", count);
        if (cursor != null) p.put("cursor", cursor);
        if (r.titleQuery != null && !r.titleQuery.isEmpty()) p.put("titleQuery", r.titleQuery);
        if (grouped) {
            p.set("dimension", query.path("dimension"));
            if (!text(query, "groupSearch").isEmpty()) p.set("search", query.path("groupSearch"));
            if (query.path("specialLabelMatches").size() > 0)
                p.set("labelMatches", query.path("specialLabelMatches"));
        } else {
            if (text(query, "order").equals("pinned")) throw error("UNSUPPORTED");
            JsonNode group = query.get("group");
            if (group != null && !group.isNull()) {
                String raw = text(group, "groupKey");
                try {
                    JsonNode parts =
                            Json.parse(raw.getBytes(java.nio.charset.StandardCharsets.UTF_8));
                    if (parts.size() != 3
                            || !parts.get(0).asText().equals("gateway-sidebar-v1")
                            || !parts.get(1).asText().equals(r.runtimeId)
                            || parts.get(2).asText().isEmpty()) throw error("INVALID_ARGUMENT");
                    p.put("groupKey", parts.get(2).asText());
                    p.set("dimension", group.path("dimension"));
                } catch (RuntimeException e) {
                    throw error("INVALID_ARGUMENT");
                }
            }
        }
        JsonNode result = service.call(c, r.runtimeId, method, p);
        JsonNode rows = result.path(grouped ? "groups" : "conversations");
        if (!rows.isArray()
                || rows.size() > count
                || cursor != null && text(result, "nextCursor").equals(cursor))
            throw error("PROTOCOL_ERROR");
        ArrayNode out = Json.array();
        for (JsonNode row : rows) {
            if (grouped) {
                String key = text(row, "key");
                if (!row.path("name").isTextual()
                        || new java.math.BigInteger(uint(row.get("count")))
                                        .compareTo(Json.SAFE_INTEGER)
                                > 0) throw error("PROTOCOL_ERROR");
                if (key.isEmpty()
                        || !Arrays.asList("computer", "agent", "group", "unknown")
                                .contains(text(row, "kind"))) throw error("PROTOCOL_ERROR");
                ObjectNode g =
                        object(
                                "groupKey",
                                new String(
                                        Json.bytes(
                                                Arrays.asList(
                                                        "gateway-sidebar-v1", r.runtimeId, key)),
                                        java.nio.charset.StandardCharsets.UTF_8),
                                "kind",
                                row.path("kind"),
                                "count",
                                row.path("count"),
                                "countAccuracy",
                                "exact",
                                "lastActivityAt",
                                number(row, "lastActivityAt"),
                                "runtimeId",
                                r.runtimeId);
                g.set("displayName", row.path("name"));
                if (row.hasNonNull("agentProductId")) g.set("productId", row.get("agentProductId"));
                for (String field : new String[] {"environmentId", "environmentType"})
                    if (row.hasNonNull(field)) g.set(field, row.get(field));
                out.add(g);
            } else out.add(NodeQueries.summary(row, r.runtimeId));
        }
        if (!service.current(target)) throw error("FORBIDDEN");
        return object(
                "items",
                out,
                "nextCursor",
                ConversationManagerPaging.wrap(result.get("nextCursor"), identity));
    }

    private JsonNode pinned(CallContext c, SidebarRowsQuery r, int limit, String identity) {
        List<Conversation> values = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        String cursorId = null, cursorAt = null;
        boolean complete = false;
        for (int page = 0; page < 10; page++) {
            ObjectNode p =
                    object(
                            "pinned",
                            true,
                            "archived",
                            false,
                            "conversationKind",
                            "standard",
                            "dataScope",
                            "local_root",
                            "limit",
                            100);
            if (cursorId != null)
                p.put("cursorConversationId", cursorId).put("cursorLastActivityAt", cursorAt);
            JsonNode result = service.call(c, r.runtimeId, "gateway.listSessions", p);
            JsonNode rows = result.path("conversations");
            if (!rows.isArray() || rows.size() > 100) throw error("PROTOCOL_ERROR");
            for (JsonNode raw : rows) {
                Conversation row =
                        Json.convert(NodeQueries.summary(raw, r.runtimeId), Conversation.class);
                if (!row.pinned || row.archived || !seen.add(row.conversationId))
                    throw error("PROTOCOL_ERROR");
                if (r.titleQuery == null
                        || row.name
                                .toLowerCase(Locale.ROOT)
                                .contains(r.titleQuery.toLowerCase(Locale.ROOT))) values.add(row);
            }
            if (rows.size() < 100 || result.path("total").asInt(-1) == rows.size()) {
                complete = true;
                break;
            }
            JsonNode last = rows.get(rows.size() - 1);
            cursorId = text(last, "id");
            cursorAt = uint(last.get("lastActivityAt"));
        }
        if (!complete) throw error("UNSUPPORTED");
        sort(values, "pinned".equals(r.order));
        Page<Conversation> result =
                ConversationManagerPaging.page(c, values, r, hash(Json.tree(values)), identity);
        return object("items", result.items, "nextCursor", result.nextCursor);
    }

    private static void sort(List<Conversation> values, boolean pinned) {
        values.sort(
                (a, b) -> {
                    int cmp = pinned ? Boolean.compare(b.pinned, a.pinned) : 0;
                    if (cmp == 0 && pinned)
                        cmp =
                                compare(
                                        number(Json.tree(a).path("presentation"), "pinOrder"),
                                        number(Json.tree(b).path("presentation"), "pinOrder"));
                    if (cmp == 0) cmp = compare(b.lastActivityAt, a.lastActivityAt);
                    if (cmp == 0) cmp = a.runtimeId.compareTo(b.runtimeId);
                    return cmp == 0 ? a.conversationId.compareTo(b.conversationId) : cmp;
                });
    }

    private Projection projection(CallContext c, String runtime, JsonNode value) {
        BusinessService.Target t = service.runtime(c, runtime);
        return BusinessService.projection("ready", "partial", t.installation, hash(value));
    }
}
