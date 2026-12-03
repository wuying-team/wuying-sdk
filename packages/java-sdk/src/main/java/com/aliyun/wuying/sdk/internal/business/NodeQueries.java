package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;

import java.util.*;

/** Pinned Node public reads: scope checks and public projections live here, never in transport. */
public final class NodeQueries {
    private final BusinessService service;

    public NodeQueries(BusinessService service) {
        this.service = service;
    }

    private JsonNode rpc(CallContext c, String runtime, String method, JsonNode params) {
        return service.call(c, runtime, method, params);
    }

    public static void required(String value) {
        if (value == null || value.trim().isEmpty()) {
            throw error("INVALID_ARGUMENT");
        }
    }

    public static void one(String value, String... values) {
        if (!Arrays.asList(values).contains(value)) {
            throw error("INVALID_ARGUMENT");
        }
    }

    private static void require(boolean value) {
        if (!value) {
            throw error("PROTOCOL_ERROR");
        }
    }

    public JsonNode read(CallContext c, String runtime, String kind, ObjectNode p) {
        required(runtime);
        switch (kind) {
            case "experts":
                return experts(c, runtime, text(p, "primaryAgentId"), false);
            case "expertDirectory":
                return experts(c, runtime, text(p, "primaryAgentId"), true);
            case "modelCatalog":
                {
                    JsonNode r =
                            rpc(
                                    c,
                                    runtime,
                                    "gateway.listAgentModels",
                                    object("agentId", p.path("agentId")));
                    return modelCatalog(r);
                }
            case "workspaces":
                {
                    JsonNode r = rpc(c, runtime, "gateway.listWorkspaces", p);
                    require(r.isObject() && r.path("entries").isArray());
                    ArrayNode rows = Json.array();
                    for (JsonNode row : r.path("entries")) {
                        rows.add(workspace(row));
                    }
                    ObjectNode out =
                            object(
                                    "current",
                                    workspace(r.path("current")),
                                    "entries",
                                    rows,
                                    "truncated",
                                    r.path("truncated").asBoolean());
                    if (r.hasNonNull("parentRef")) {
                        out.set("parentWorkspaceId", r.get("parentRef"));
                    }
                    return out;
                }
            case "storageContext":
                {
                    advertised(c, runtime, "gateway.getConversationStorageContext");
                    return storage(
                            rpc(c, runtime, "gateway.getConversationStorageContext", p),
                            runtime,
                            text(p, "conversationId"));
                }
            case "messageFiles":
                return files(rpc(c, runtime, "gateway.readMessageFiles", p), runtime, p);
            case "draft.list":
            case "draft.preview":
                {
                    JsonNode r =
                            rpc(
                                    c,
                                    runtime,
                                    "gateway.listDraftAttachments",
                                    object("draftId", p.path("draftId")));
                    require(
                            text(r, "draftId").equals(text(p, "draftId"))
                                    && r.path("items").isArray()
                                    && r.path("items").size() <= 2048);
                    if (kind.equals("draft.list")) {
                        return draft(r, runtime, text(p, "draftId"));
                    }
                    boolean found = false;
                    for (JsonNode item : r.path("items")) {
                        found |=
                                text(item, "draftId").equals(text(p, "draftId"))
                                        && text(item.path("attachment"), "id")
                                                .equals(text(p, "attachmentId"));
                    }
                    if (!found) {
                        throw error("NOT_FOUND");
                    }
                    JsonNode preview =
                            rpc(
                                    c,
                                    runtime,
                                    "gateway.getAttachment",
                                    object("attachmentId", p.path("attachmentId")));
                    require(text(preview, "attachmentId").equals(text(p, "attachmentId")));
                    ObjectNode out = Json.object();
                    for (String key :
                            Arrays.asList(
                                    "attachmentId",
                                    "kind",
                                    "mime",
                                    "title",
                                    "text",
                                    "unavailableReason")) {
                        if (preview.hasNonNull(key)) out.set(key, preview.get(key));
                    }
                    String url = text(preview, "dataUrl");
                    if (url.matches("(?s)data:image/(png|jpeg|gif|webp);base64,.*"))
                        out.put("dataUrl", url);
                    if (Json.bytes(out).length > 15000000) throw error("UNSUPPORTED");
                    return out;
                }
            case "conversationSummary":
                {
                    JsonNode r = session(c, runtime, text(p, "conversationId"), true);
                    ObjectNode out = summary(r.path("conversation"), runtime);
                    if (service.config.isScopedReadiness()) {
                        String owner = null;
                        try {
                            JsonNode group =
                                    service.messaging(c)
                                            .resolveConversation(
                                                    c,
                                                    text(p, "conversationId"),
                                                    service.controller(c, runtime));
                            owner =
                                    service.runtimeForController(
                                            c, text(group, "controllerUserId"));
                        } catch (BusinessException e) {
                            if (!Arrays.asList("NOT_FOUND", "FORBIDDEN").contains(e.getCode()))
                                throw e;
                        }
                        if (owner != null) out.put("runtimeId", owner);
                        else {
                            out.put("availability", "unavailable");
                            JsonNode no =
                                    object(
                                            "supported",
                                            false,
                                            "reasonCode",
                                            "SUMMARY_SOURCE_RUNTIME_UNAVAILABLE");
                            out.set(
                                    "capabilities",
                                    object(
                                            "send",
                                            no,
                                            "configure",
                                            no,
                                            "members",
                                            no,
                                            "resources",
                                            no));
                        }
                    }
                    return out;
                }
            case "members":
                return members(
                        session(c, runtime, text(p, "conversationId"), true),
                        runtime,
                        text(p, "conversationId"),
                        service.catalog(c, runtime).agents);
            case "executions":
                return executions(
                        session(c, runtime, text(p, "conversationId"), true),
                        runtime,
                        text(p, "conversationId"));
            case "presentation":
                {
                    required(text(p, "conversationId"));
                    required(text(p, "messageId"));
                    Projector.View view = service.view(c, runtime);
                    Message selected = null;
                    for (Message message : view.messages) {
                        if (message.conversationId.equals(text(p, "conversationId"))
                                && message.messageId.equals(text(p, "messageId")))
                            selected = message;
                    }
                    if (selected == null) throw error("SYNC_NOT_READY");
                    JsonNode detail =
                            service.processes.detail(
                                    c,
                                    () ->
                                            rpc(
                                                    c,
                                                    runtime,
                                                    "gateway.getTurnDetail",
                                                    object(
                                                            "groupConversationId",
                                                            p.path("conversationId"),
                                                            "messageId",
                                                            p.path("messageId"))));
                    if (Json.bytes(detail).length > 2097152) throw error("UNSUPPORTED");
                    return PresentationProjector.project(selected, detail, true);
                }
            case "composer":
                return composer(c, runtime, p);
            default:
                throw error("UNSUPPORTED");
        }
    }

    public void advertised(CallContext c, String runtime, String method) {
        JsonNode r = rpc(c, runtime, "initialize", object("protocol", "agui"));
        require(r.path("methods").isArray());
        boolean yes = false;
        for (JsonNode m : r.path("methods")) {
            require(m.isTextual());
            yes |= m.asText().equals(method);
        }
        if (!yes) throw error("UNSUPPORTED");
    }

    public JsonNode session(CallContext c, String runtime, String id, boolean projectionOnly) {
        required(id);
        JsonNode r =
                rpc(
                        c,
                        runtime,
                        "gateway.getSession",
                        object("conversationId", id, "projectionOnly", projectionOnly));
        require(text(r.path("conversation"), "id").equals(id));
        return r;
    }

    public static ObjectNode workspace(JsonNode row) {
        String id = text(row, "workspaceRef");
        require(!id.isEmpty());
        return object(
                "workspaceId",
                id,
                "name",
                text(row, "name"),
                "displayPath",
                text(row, "displayPath"));
    }

    public static ObjectNode modelCatalog(JsonNode result) {
        require(result.isObject() && result.path("models").isArray());
        String revision = new java.math.BigInteger(hash(result).substring(0, 15), 16).toString();
        ArrayNode models = Json.array();
        List<String> defaults = new ArrayList<>();
        for (JsonNode row : result.path("models")) {
            require(row.isObject() && row.path("id").isTextual() && !text(row, "id").isEmpty());
            String id = text(row, "id");
            ObjectNode model =
                    object(
                            "modelId",
                            id,
                            "name",
                            row.path("name").isTextual() ? text(row, "name") : id,
                            "available",
                            true,
                            "revision",
                            revision);
            if (row.path("default").isBoolean()) {
                model.set("isDefault", row.get("default"));
                if (row.path("default").asBoolean()) defaults.add(id);
            }
            for (String[] field :
                    new String[][] {
                        {"provider", "providerName"},
                        {"groupName", "groupName"},
                        {"description", "description"}
                    }) if (row.path(field[0]).isTextual()) model.set(field[1], row.get(field[0]));
            if (row.path("sortOrder").isNumber()) model.set("sortOrder", row.get("sortOrder"));
            if (row.path("features").isObject()) {
                ObjectNode features = Json.object();
                row.path("features")
                        .fields()
                        .forEachRemaining(
                                e -> {
                                    if (e.getValue().isBoolean())
                                        features.set(e.getKey(), e.getValue());
                                });
                model.set("features", features);
            }
            if (row.path("thinkingConfig").isObject()) {
                JsonNode config = row.path("thinkingConfig");
                ArrayNode choices = Json.array();
                if (config.path("options").isArray())
                    for (JsonNode option : config.path("options"))
                        if (option.path("value").isTextual() && option.path("label").isTextual())
                            choices.add(option);
                ObjectNode thinking =
                        object(
                                "supported",
                                config.path("supported").isBoolean()
                                        && config.path("supported").asBoolean(),
                                "options",
                                choices);
                if (config.path("required").isBoolean())
                    thinking.set("required", config.get("required"));
                if (config.path("defaultValue").isTextual())
                    thinking.set("defaultValue", config.get("defaultValue"));
                model.set("thinking", thinking);
            }
            if (row.path("config").path("input").isArray()) {
                boolean all = true;
                for (JsonNode modality : row.path("config").path("input"))
                    all &= modality.isTextual();
                if (all) model.set("inputModalities", row.path("config").path("input"));
            }
            models.add(model);
        }
        ObjectNode out = object("models", models);
        if (defaults.size() == 1) out.put("defaultModelId", defaults.get(0));
        return out;
    }

    private JsonNode experts(CallContext c, String runtime, String primaryId, boolean directory) {
        required(primaryId);
        JsonNode inventory = rpc(c, runtime, "gateway.listDirectoryAgents", Json.object());
        require(inventory.isArray());
        List<JsonNode> primaries = new ArrayList<>();
        for (JsonNode item : inventory) {
            require(item.isObject());
            if (text(item, "id").equals(primaryId)) primaries.add(item);
        }
        if (primaries.size() != 1) throw error(primaries.isEmpty() ? "NOT_FOUND" : "CONFLICT");
        JsonNode primary = primaries.get(0);
        if (directory) {
            for (String field : new String[] {"catalogId", "envType", "envId", "type"})
                require(primary.path(field).isTextual());
            require(!text(primary, "catalogId").isEmpty() && !text(primary, "type").isEmpty());
        }
        LinkedHashSet<String> ids = new LinkedHashSet<>();
        List<JsonNode> profiles = new ArrayList<>();
        for (JsonNode item : inventory) {
            boolean same = true;
            for (String key :
                    new String[] {
                        "catalogId", "envType", "envId", directory ? "type" : "adapterType"
                    }) same &= text(item, key).equals(text(primary, key));
            if (same && !text(item, "subAgentId").isEmpty()) {
                ids.add(text(item, "subAgentId"));
                profiles.add(item);
            }
        }
        if (ids.size() > 128) throw error("UNSUPPORTED");
        JsonNode resolution =
                rpc(
                        c,
                        runtime,
                        "gateway.listDirectoryAgents",
                        object(
                                "profileResolution",
                                object("primaryAgentId", primaryId, "subAgentIds", ids)));
        require(
                resolution.path("schemaVersion").asInt() == 1
                        && text(resolution, "primaryAgentId").equals(primaryId)
                        && resolution.path("profiles").isArray());
        for (String key : new String[] {"catalogId", "envType", "envId"})
            require(text(resolution, key).equals(text(primary, key)));
        Set<String> seen = new HashSet<>();
        ArrayNode out = Json.array();
        for (JsonNode row : resolution.path("profiles")) {
            String id = text(row, "subAgentId"),
                    status = text(row, "status"),
                    agent = text(row, "agentId");
            require(
                    ids.contains(id)
                            && seen.add(id)
                            && Arrays.asList(
                                            "available",
                                            "missing",
                                            "ambiguous",
                                            "disabled",
                                            "unavailable")
                                    .contains(status));
            JsonNode match = null;
            int count = 0;
            for (JsonNode profile : profiles)
                if (text(profile, "subAgentId").equals(id) && text(profile, "id").equals(agent)) {
                    match = profile;
                    count++;
                }
            if (status.equals("available")) require(!agent.isEmpty() && count == 1);
            JsonNode cap =
                    status.equals("available")
                            ? object("supported", true)
                            : object(
                                    "supported",
                                    false,
                                    "reasonCode",
                                    "PROFILE_" + status.toUpperCase(Locale.ROOT));
            out.add(
                    object(
                            "runtimeId",
                            runtime,
                            "primaryAgentId",
                            primaryId,
                            "expertId",
                            id,
                            "agentId",
                            agent,
                            "name",
                            match == null ? id : fallback(text(match, "name"), id),
                            "status",
                            status,
                            "capabilities",
                            object("privateChat", cap, "groupMember", cap)));
        }
        return directory
                ? object(
                        "runtimeId",
                        runtime,
                        "primaryAgentId",
                        primaryId,
                        "experts",
                        out,
                        "complete",
                        seen.size() == ids.size())
                : out;
    }

    public static ObjectNode summary(JsonNode row, String runtime) {
        String id = text(row, "id"), role = text(row, "conversationRole");
        require(
                !id.isEmpty()
                        && Arrays.asList("primary", "group").contains(role)
                        && row.path("name").isTextual());
        String status = text(row, "status");
        java.math.BigInteger activity = positive(row.get("lastActivityAt"));
        if (activity.signum() == 0) activity = positive(row.get("createdAt"));
        if (activity.signum() > 0
                && activity.compareTo(new java.math.BigInteger("1000000000000")) < 0)
            activity = activity.multiply(java.math.BigInteger.valueOf(1000));
        ObjectNode presentation =
                object(
                        "kind",
                        "standard",
                        "visibleInSidebar",
                        true,
                        "pinOrder",
                        decimal(row.get("pinnedOrder")),
                        "pinnedAt",
                        decimal(row.get("pinnedAt")));
        for (String[] field :
                new String[][] {
                    {"agentProductId", "productId"},
                    {"environmentId", "environmentId"},
                    {"environmentName", "environmentName"}
                })
            if (!text(row, field[0]).isEmpty()) presentation.put(field[1], text(row, field[0]));
        JsonNode no = object("supported", false, "reasonCode", "SUMMARY_REQUIRES_ACTIVATION");
        return object(
                "runtimeId",
                runtime,
                "conversationId",
                id,
                "name",
                row.path("name"),
                "mode",
                role.equals("group") ? "group" : "single",
                "agentId",
                text(row, "agentId"),
                "archived",
                row.path("archived").isIntegralNumber() && row.path("archived").asInt() == 1,
                "pinned",
                row.path("pinned").isIntegralNumber() && row.path("pinned").asInt() == 1,
                "lastActivityAt",
                activity.toString(),
                "revision",
                decimal(row.get("updatedAt")),
                "executionState",
                status.equals("running")
                        ? "running"
                        : status.equals("session_error") ? "error" : "idle",
                "availability",
                "unknown",
                "presentation",
                presentation,
                "capabilities",
                object("send", no, "configure", no, "members", no, "resources", no));
    }

    private static String decimal(JsonNode value) {
        if (value == null || value.isNull() || value.isMissingNode()) return "0";
        if (value.isNumber()) {
            try {
                java.math.BigInteger n = value.decimalValue().toBigIntegerExact();
                require(n.signum() >= 0 && n.compareTo(Json.SAFE_INTEGER) <= 0);
                return n.toString();
            } catch (ArithmeticException e) {
                throw error("PROTOCOL_ERROR");
            }
        }
        return uint(value);
    }

    private static java.math.BigInteger positive(JsonNode value) {
        if (value == null || value.isNull()) return java.math.BigInteger.ZERO;
        try {
            java.math.BigInteger n = new java.math.BigInteger(value.asText());
            return n.signum() < 0
                    ? java.math.BigInteger.ZERO
                    : new java.math.BigInteger(decimal(value));
        } catch (NumberFormatException e) {
            throw error("PROTOCOL_ERROR");
        }
    }

    public static JsonNode members(JsonNode session, String runtime, String conversation) {
        return members(session, runtime, conversation, Json.array());
    }

    public static JsonNode members(
            JsonNode session, String runtime, String conversation, JsonNode agents) {
        JsonNode row = session.path("conversation");
        require(
                text(row, "id").equals(conversation)
                        && text(row, "conversationRole").equals("group")
                        && session.path("members").isArray());
        boolean stale = session.path("readProjection").path("stale").asBoolean();
        ArrayNode result = Json.array();
        for (JsonNode member : session.path("members")) {
            if (member.path("removedAt").asLong() != 0 || text(member, "status").equals("removed"))
                continue;
            JsonNode agent = Json.object();
            int matches = 0;
            for (JsonNode candidate : agents)
                if (text(candidate, "id").equals(text(member, "agentId"))) {
                    agent = candidate;
                    matches++;
                }
            if (matches != 1) agent = Json.object();
            boolean coordinator = first(member, "role", "memberRole").equals("primary_receiver"),
                    editable =
                            fallback(
                                                    text(member, "adapterType"),
                                                    first(agent, "type", "adapterType"))
                                            .equals("acp")
                                    && text(member, "subAgentId").isEmpty()
                                    && text(agent, "subAgentId").isEmpty();
            JsonNode yes = object("supported", true),
                    no =
                            object(
                                    "supported",
                                    false,
                                    "reasonCode",
                                    stale
                                            ? "STALE_READ"
                                            : coordinator
                                                    ? "COORDINATOR_IDENTITY"
                                                    : "PROFILE_OWNS_CONFIGURATION");
            ObjectNode value =
                    object(
                            "memberId",
                            member.path("id"),
                            "actor",
                            object(
                                    "kind",
                                    "agent",
                                    "runtimeId",
                                    runtime,
                                    "agentId",
                                    member.path("agentId")),
                            "displayName",
                            fallback(first(member, "identityName", "name"), text(member, "id")),
                            "role",
                            coordinator ? "coordinator" : "participant",
                            "status",
                            fallback(text(member, "status"), "active"),
                            "revision",
                            number(member, "updatedAt"),
                            "capabilities",
                            object(
                                    "editName",
                                    !stale && editable && !coordinator ? yes : no,
                                    "editModel",
                                    !stale && (editable || coordinator) ? yes : no,
                                    "editResponsibility",
                                    !stale && editable && !coordinator ? yes : no,
                                    "remove",
                                    !stale && !coordinator ? yes : no));
            JsonNode card = parse(member.get("agentCard"));
            String description = text(card, "description");
            value.set(
                    "configuration",
                    object(
                            "responsibility",
                            description.isEmpty()
                                    ? object("source", coordinator || editable ? "none" : "profile")
                                    : object("source", "group", "text", description),
                            "desired",
                            object(
                                    "modelId",
                                    text(member, "model"),
                                    "responsibility",
                                    description.isEmpty()
                                            ? object("mode", "inherit")
                                            : object("mode", "override", "text", description)),
                            "application",
                            "unknown"));
            if (member.hasNonNull("model")) value.set("modelId", member.get("model"));
            if (!stale && row.hasNonNull("groupConfigRevision"))
                value.put("writeVersion", uint(row.get("groupConfigRevision")));
            result.add(value);
        }
        ObjectNode out = object("members", result, "complete", !stale);
        if (!stale) out.put("knownTotal", result.size());
        return out;
    }

    public static JsonNode executions(JsonNode session, String runtime, String conversation) {
        JsonNode conv = session.path("conversation");
        require(text(conv, "id").equals(conversation));
        ArrayNode out = Json.array();
        String role = text(conv, "conversationRole");
        if (session.path("readProjection").path("stale").asBoolean()
                || !Arrays.asList("primary", "group").contains(role))
            return object("executions", out, "complete", false);
        if (session.path("turns").isArray())
            for (JsonNode turn : session.path("turns")) {
                String owner = first(turn, "ConversationID", "conversationId"),
                        id = first(turn, "ID", "id");
                if (owner.equals(conversation)
                        && first(turn, "Status", "status").equals("active")
                        && !id.isEmpty())
                    out.add(execution(runtime, conversation, owner, id, "single", null));
            }
        if (session.path("groupActiveChildren").isArray())
            for (JsonNode child : session.path("groupActiveChildren")) {
                if (!text(child, "parentConversationId").equals(conversation)
                        || !text(child, "conversationRole").equals("child")
                        || !child.path("conversationId").isTextual()
                        || !child.path("turnId").isTextual()
                        || !child.path("memberId").isTextual()) continue;
                String owner = text(child, "conversationId"), id = text(child, "turnId");
                out.add(
                        execution(
                                runtime,
                                conversation,
                                owner,
                                id,
                                owner.equals(text(session, "coordinatorConversationId"))
                                        ? "coordinator"
                                        : "participant",
                                text(child, "memberId")));
            }
        return object(
                "executions",
                out,
                "complete",
                session.path("turns").isArray()
                        && (role.equals("primary")
                                || session.path("groupActiveChildren").isArray()));
    }

    private static ObjectNode execution(
            String runtime, String root, String owner, String turn, String role, String member) {
        String revision =
                new java.math.BigInteger(
                                hash(Json.tree(Arrays.asList(owner, turn, role))).substring(0, 15),
                                16)
                        .toString();
        ObjectNode out =
                object(
                        "runtimeId",
                        runtime,
                        "conversationId",
                        root,
                        "executionId",
                        new String(
                                Json.canonical(Json.tree(Arrays.asList(owner, turn))),
                                java.nio.charset.StandardCharsets.UTF_8),
                        "ownerConversationId",
                        owner,
                        "turnId",
                        turn,
                        "role",
                        role,
                        "state",
                        "active",
                        "cancel",
                        object("supported", true),
                        "revision",
                        revision);
        if (member != null) out.put("memberId", member);
        return out;
    }

    public static JsonNode storage(JsonNode value, String runtime, String conversation) {
        require(
                value.path("schemaVersion").asInt() == 1
                        && text(value, "conversationId").equals(conversation));
        String state = text(value, "state");
        require(Arrays.asList("ready", "unbound", "unavailable").contains(state));
        ObjectNode out =
                object(
                        "runtimeId",
                        runtime,
                        "conversationId",
                        conversation,
                        "schemaVersion",
                        1,
                        "state",
                        state);
        if (state.equals("ready")) {
            require(
                    text(value, "productType").equals("AIStorage")
                            && text(value, "driveType").equals("imGroup")
                            && !text(value, "imGroupId").isEmpty()
                            && !text(value, "imGroupId").startsWith("agv_"));
            for (String k :
                    new String[] {"productType", "driveType", "imGroupId", "storageEnvironment"})
                if (value.hasNonNull(k)) out.set(k, value.get(k));
            if (value.hasNonNull("storageEnvironment"))
                require(Arrays.asList("online", "pre").contains(text(value, "storageEnvironment")));
        } else if (state.equals("unavailable")) {
            require(
                    Arrays.asList("IM_CONTEXT_UNAVAILABLE", "ENVIRONMENT_UNVERIFIED")
                            .contains(text(value, "reason")));
            out.set("reason", value.get("reason"));
        }
        return out;
    }

    public static JsonNode files(JsonNode value, String runtime, JsonNode request) {
        require(
                value.path("schemaVersion").asInt() == 1
                        && text(value, "conversationId").equals(text(request, "conversationId"))
                        && value.path("messages").isArray()
                        && value.path("messages").size() == request.path("messages").size());
        Set<String> requested = new HashSet<>(), seen = new HashSet<>();
        for (JsonNode q : request.path("messages")) requested.add(text(q, "messageId"));
        ArrayNode messages = Json.array();
        for (JsonNode page : value.path("messages")) {
            String id = text(page, "messageId");
            require(
                    requested.contains(id)
                            && seen.add(id)
                            && page.path("files").isArray()
                            && page.path("files").size() <= 5
                            && text(page, "coverage").equals("complete")
                            && !text(page, "resourceRevision").isEmpty());
            Set<String> refs = new HashSet<>();
            ArrayNode files = Json.array();
            for (JsonNode f : page.path("files")) {
                String ref = text(f, "refId"),
                        source = text(f, "sourceKind"),
                        state = text(f, "state");
                require(
                        !ref.isEmpty()
                                && refs.add(ref)
                                && Arrays.asList("attachment", "artifact").contains(source)
                                && Arrays.asList("ready", "pending", "unknown", "unavailable")
                                        .contains(state)
                                && f.path("name").isTextual()
                                && text(f, "name").length() <= 1024);
                ObjectNode row =
                        object(
                                "refId",
                                ref,
                                "sourceKind",
                                source,
                                "name",
                                f.path("name"),
                                "state",
                                state);
                if (f.hasNonNull("size")) row.put("size", uint(f.get("size")));
                if (source.equals("attachment")) {
                    require(!text(f, "attachmentId").isEmpty());
                    row.set("attachmentId", f.get("attachmentId"));
                }
                if (state.equals("ready")) {
                    for (String key : new String[] {"groupId", "driveId", "fileId"}) {
                        require(!text(f, key).isEmpty());
                        row.set(key, f.get(key));
                    }
                    if (f.hasNonNull("regionId")) row.set("regionId", f.get("regionId"));
                } else row.put("reason", fallback(text(f, "reason"), "SOURCE_UNAVAILABLE"));
                files.add(row);
            }
            ObjectNode out =
                    object(
                            "messageId",
                            id,
                            "files",
                            files,
                            "resourceRevision",
                            page.path("resourceRevision"),
                            "coverage",
                            "complete");
            if (page.hasNonNull("nextCursor")) out.set("nextCursor", page.get("nextCursor"));
            messages.add(out);
        }
        return object(
                "runtimeId",
                runtime,
                "conversationId",
                request.path("conversationId"),
                "schemaVersion",
                1,
                "messages",
                messages);
    }

    private static JsonNode draft(JsonNode value, String runtime, String id) {
        ArrayNode rows = Json.array();
        for (JsonNode item : value.path("items")) {
            require(text(item, "draftId").equals(id));
            JsonNode a = item.path("attachment");
            require(
                    !text(a, "id").isEmpty()
                            && !text(a, "name").isEmpty()
                            && !text(a, "mime").isEmpty());
            rows.add(
                    object(
                            "runtimeId",
                            runtime,
                            "draftId",
                            id,
                            "attachmentId",
                            a.path("id"),
                            "name",
                            a.path("name"),
                            "mime",
                            a.path("mime"),
                            "kind",
                            a.path("kind"),
                            "size",
                            uint(a.get("size")),
                            "createdAt",
                            uint(item.get("createdAt"))));
        }
        return object(
                "runtimeId",
                runtime,
                "draftId",
                id,
                "items",
                rows,
                "remoteUpload",
                value.path("remoteUploadSupported").asBoolean()
                        ? object("supported", true)
                        : object("supported", false, "reasonCode", "REMOTE_UPLOAD_NOT_CONFIGURED"));
    }

    private JsonNode composer(CallContext c, String runtime, ObjectNode p) {
        String conversation = text(p, "conversationId");
        JsonNode session = session(c, runtime, conversation, false),
                selected = null,
                coordinator = null;
        for (JsonNode member : session.path("members")) {
            if (text(member, "id").equals(text(p, "memberId"))) selected = member;
            if (Arrays.asList("primary_receiver", "coordinator")
                    .contains(first(member, "memberRole", "role"))) coordinator = member;
        }
        if (!text(p, "memberId").isEmpty() && selected == null) throw error("NOT_FOUND");
        String agent =
                selected != null
                        ? text(selected, "agentId")
                        : coordinator != null
                                ? text(coordinator, "agentId")
                                : text(session.path("conversation"), "agentId");
        if (agent.isEmpty()) throw error("SYNC_NOT_READY");
        JsonNode models = rpc(c, runtime, "gateway.listAgentModels", object("agentId", agent)),
                config = session.path("sessionConfig"),
                current = null;
        String model =
                selected != null && !text(selected, "model").isEmpty()
                        ? text(selected, "model")
                        : text(config, "model");
        List<JsonNode> matching = new ArrayList<>(), defaults = new ArrayList<>();
        for (JsonNode candidate : models.path("models")) {
            if (text(candidate, "id").equals(model)) matching.add(candidate);
            if (candidate.path("default").asBoolean()) defaults.add(candidate);
        }
        if (matching.size() == 1) current = matching.get(0);
        else if (defaults.size() == 1) current = defaults.get(0);
        ArrayNode options = Json.array();
        for (String id :
                new String[] {"model", "runtime.thinkingLevel", "runtime.permissionPreset"})
            if (config.path(id).isTextual()) {
                ObjectNode option =
                        object(
                                "optionId",
                                id,
                                "name",
                                id,
                                "type",
                                "string",
                                "value",
                                config.path(id));
                if (id.equals("runtime.thinkingLevel")
                        && current != null
                        && current.path("thinkingConfig").path("options").isArray()) {
                    ArrayNode values = Json.array();
                    for (JsonNode value : current.path("thinkingConfig").path("options"))
                        if (value.path("value").isTextual() && value.path("label").isTextual())
                            values.add(value);
                    option.set("options", values);
                }
                options.add(option);
            }
        JsonNode no = object("supported", false, "reasonCode", "REMOTE_CAPABILITY_NOT_EXPOSED"),
                yes = object("supported", true),
                draft = no,
                send = no;
        Projector.View view = service.view(c, runtime);
        String revision = "0";
        for (Conversation conv : view.conversations)
            if (conv.conversationId.equals(conversation)) {
                send = Json.tree(conv.capabilities.send);
                revision = conv.revision;
            }
        try {
            JsonNode probe =
                    rpc(
                            c,
                            runtime,
                            "gateway.listDraftAttachments",
                            object("draftId", "sdk-capability-probe-" + UUID.randomUUID()));
            require(
                    probe.path("items").isArray()
                            && probe.path("remoteUploadSupported").isBoolean());
            draft =
                    probe.path("remoteUploadSupported").asBoolean()
                            ? yes
                            : object(
                                    "supported",
                                    false,
                                    "reasonCode",
                                    "REMOTE_UPLOAD_NOT_CONFIGURED");
        } catch (BusinessException e) {
            if (!e.getCode().equals("UNSUPPORTED")) throw e;
        }
        return object(
                "runtimeId",
                runtime,
                "conversationId",
                conversation,
                "agentId",
                agent,
                "memberId",
                p.path("memberId"),
                "capabilities",
                object(
                        "send",
                        send,
                        "thinking",
                        models.path("features").path("thinking").asBoolean()
                                        && current != null
                                        && current.path("thinkingConfig")
                                                .path("supported")
                                                .asBoolean()
                                ? yes
                                : no,
                        "steer",
                        models.path("features").path("steer").asBoolean() ? yes : no,
                        "skills",
                        no,
                        "tools",
                        no,
                        "knowledge",
                        no,
                        "draftAttachments",
                        draft,
                        "voice",
                        no,
                        "hostPlugins",
                        no),
                "configOptions",
                options,
                "attachments",
                object(
                        "maxFileBytes",
                        "10485760",
                        "coverage",
                        object("state", "partial", "reasonCode", "RECIPIENT_LIMITS_NOT_DECLARED")),
                "revision",
                revision);
    }
}
