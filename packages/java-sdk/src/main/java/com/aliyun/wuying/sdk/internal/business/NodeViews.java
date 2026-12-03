package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.*;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;

import java.util.*;
import java.util.concurrent.ConcurrentHashMap;

/** Public metadata/details are kept separate from durable rows and their checkpoints. */
public final class NodeViews {
    private final BusinessService service;
    private final Map<String, List<Projector.Entry>> recovered = new ConcurrentHashMap<>();

    public NodeViews(BusinessService service) {
        this.service = service;
    }

    public static void enrich(Projector.View view) {
        for (Conversation conversation : view.conversations) {
            JsonNode p = null;
            for (Projector.Entry entry : view.entries)
                if (entry.source().equals("store")
                        && entry.type().equals("conversation")
                        && text(entry.p, "conversation_id").equals(conversation.conversationId)
                        && !text(entry.p, "op").equals("delete")) p = entry.p;
            if (p == null) continue;
            JsonNode extra = parse(p.get("extra"));
            String path =
                    fallback(
                            text(p, "directory"),
                            fallback(
                                    text(extra.path("remoteWorkspace"), "displayPath"),
                                    text(extra, "workspace")));
            JsonNode yes = object("supported", true),
                    no = object("supported", false, "reasonCode", "WORKSPACE_UNAVAILABLE");
            ObjectNode header =
                    object(
                            "actions",
                            object(
                                    "pin",
                                    yes,
                                    "rename",
                                    yes,
                                    "archive",
                                    text(p, "conversation_kind").equals("cron")
                                                    || text(p, "origin_type").equals("cron")
                                            ? object(
                                                    "supported",
                                                    false,
                                                    "reasonCode",
                                                    "SCHEDULED_CONVERSATION")
                                            : yes,
                                    "copyWorkspace",
                                    path.isEmpty() ? no : yes));
            if (!path.isEmpty())
                header.set(
                        "workspace",
                        object("displayPath", path, "copyPath", path, "platform", "unknown"));
            conversation.header = Json.convert(header, ConversationHeaderMetadata.class);
            String role = text(p, "conversation_role"), kind = text(p, "conversation_kind");
            boolean visible =
                    kind.equals("standard")
                            && Arrays.asList("primary", "group").contains(role)
                            && text(p, "parent_conversation_id").isEmpty()
                            && !Arrays.asList(
                                            "cron",
                                            "digital_avatar",
                                            "graph-event",
                                            "daily-summary")
                                    .contains(text(p, "origin_type"))
                            && !extra.path("voiceCallConversation").asBoolean()
                            && !extra.path("senseTraceId").isTextual()
                            && !extra.path("voiceTaskChild").asBoolean()
                            && !text(p, "conversation_id").startsWith("mindinsight-graph-events-")
                            && !text(p, "conversation_id").startsWith("mindinsight-daily-summary-");
            ObjectNode presentation =
                    object(
                            "kind",
                            Arrays.asList("standard", "cron", "voice_call").contains(kind)
                                    ? kind
                                    : "unknown",
                            "visibleInSidebar",
                            visible,
                            "pinOrder",
                            number(p, "pinned_order"),
                            "pinnedAt",
                            number(p, "pinned_at"));
            for (String[] field :
                    new String[][] {
                        {"agent_product_id", "productId"},
                        {"environment_id", "environmentId"},
                        {"environment_name", "environmentName"},
                        {"environment_type", "environmentType"}
                    })
                if (!text(p, field[0]).isEmpty()) presentation.put(field[1], text(p, field[0]));
            conversation.presentation = Json.convert(presentation, ConversationPresentation.class);
        }
        for (List<Member> list : view.members.values())
            for (Member member : list) {
                JsonNode p = null;
                for (Projector.Entry entry : view.entries)
                    if (entry.type().equals("conversation_member")
                            && text(entry.p, "member_id").equals(member.memberId)) p = entry.p;
                if (p == null) continue;
                JsonNode card = parse(p.get("agent_card"));
                String description = text(card, "description");
                member.configuration =
                        Json.convert(
                                object(
                                        "responsibility",
                                        description.isEmpty()
                                                ? object("source", "none")
                                                : object("source", "group", "text", description),
                                        "desired",
                                        object(
                                                "modelId",
                                                member.modelId,
                                                "responsibility",
                                                description.isEmpty()
                                                        ? object("mode", "inherit")
                                                        : object(
                                                                "mode",
                                                                "override",
                                                                "text",
                                                                description)),
                                        "application",
                                        "unknown"),
                                MemberConfiguration.class);
            }
    }

    public JsonNode cached(Projector.View view, PresentationQuery query) {
        Message message = null;
        for (Message candidate : view.messages)
            if (candidate.conversationId.equals(query.conversationId)
                    && candidate.messageId.equals(query.messageId)) message = candidate;
        if (message == null) return null;
        JsonNode bubble = null;
        for (Projector.Entry entry : view.entries)
            if (entry.source().equals("store")
                    && entry.type().equals("conversation_message")
                    && text(entry.p, "conversation_id").equals(query.conversationId)
                    && text(entry.p, "id").equals(query.messageId)) bubble = entry.p;
        if (bubble == null
                || text(bubble, "source_conversation_id").isEmpty()
                || text(bubble, "turn_id").isEmpty()) return null;
        String owner = text(bubble, "source_conversation_id"), turn = text(bubble, "turn_id");
        JsonNode start = null, end = null;
        List<Projector.Entry> span = new ArrayList<>();
        for (Projector.Entry entry : view.entries)
            if (Projector.item(entry.type())
                    && text(entry.p, "conversation_id").equals(owner)
                    && text(entry.p, "turn_id").equals(turn)
                    && !text(entry.p, "op").equals("delete")) {
                span.add(entry);
                if (text(entry.p, "msg_id").equals(text(bubble, "start_item_id"))) start = entry.p;
                if (text(entry.p, "msg_id").equals(text(bubble, "end_item_id"))) end = entry.p;
            }
        if (start == null || end == null) return null;
        ArrayNode items = Json.array();
        for (Projector.Entry entry : span) {
            JsonNode p = entry.p;
            String kind = text(p, "kind");
            if (compare(number(p, "position"), number(start, "position")) < 0
                    || compare(number(p, "position"), number(end, "position")) > 0) continue;
            if (!Arrays.asList(
                                    "assistant_message",
                                    "reasoning",
                                    "tool_call",
                                    "error",
                                    "user_message")
                            .contains(kind)
                    && !(kind.equals("interjection")
                            && (text(p, "status").equals("pending")
                                    || parse(p.get("data_json"))
                                            .path("group_visible")
                                            .asBoolean()))) continue;
            items.add(
                    object(
                            "id",
                            p.path("msg_id"),
                            "conversationId",
                            owner,
                            "turnId",
                            turn,
                            "kind",
                            kind,
                            "status",
                            p.path("status"),
                            "position",
                            p.path("position"),
                            "updatedAt",
                            p.path("updated_at"),
                            "visibility",
                            "customer_visible",
                            "data",
                            p.path("data_json")));
        }
        return PresentationProjector.project(
                message,
                object(
                        "messageId",
                        message.messageId,
                        "turnId",
                        turn,
                        "conversationId",
                        owner,
                        "items",
                        items),
                false,
                parse(bubble.get("summary_output_json")).path("contentRedacted").asBoolean());
    }

    public List<MemberCandidate> memberCandidates(
            CallContext c, ConversationRef ref, Projector.View view) {
        return candidates(
                ref.runtimeId, ref.conversationId, service.catalog(c, ref.runtimeId).agents, view);
    }

    private static List<MemberCandidate> candidates(
            String runtime, String conversation, JsonNode agents, Projector.View view) {
        List<MemberCandidate> result = new ArrayList<>();
        for (JsonNode row : agents) {
            String adapter = fallback(text(row, "type"), text(row, "adapterType")),
                    id = text(row, "id");
            boolean known = adapter.equals("acp") || !text(row, "subAgentId").isEmpty(),
                    primary = text(row.path("routing"), "role").equals("primary");
            if (Arrays.asList("hook", "gateway").contains(adapter) || !known && !primary) continue;
            JsonNode yes = object("supported", true),
                    editable =
                            adapter.equals("acp")
                                    ? yes
                                    : object(
                                            "supported",
                                            false,
                                            "reasonCode",
                                            "PROFILE_OWNS_CONFIGURATION");
            boolean
                    available =
                            row.path("enabled").asBoolean() && row.path("available").asBoolean(),
                    present = false,
                    coordinator = false;
            for (Member member : view.members.getOrDefault(conversation, Collections.emptyList()))
                if (member.actor != null
                        && member.actor.agentId.equals(id)
                        && !member.status.equals("removed")) {
                    present = true;
                    coordinator |= member.role.equals("coordinator");
                }
            JsonNode add =
                    coordinator
                            ? object(
                                    "supported", false, "reasonCode", "COORDINATOR_ALREADY_PRESENT")
                            : present && !adapter.equals("acp")
                                    ? object(
                                            "supported",
                                            false,
                                            "reasonCode",
                                            "IDENTITY_ALREADY_PRESENT")
                                    : known && available
                                            ? yes
                                            : object(
                                                    "supported",
                                                    false,
                                                    "reasonCode",
                                                    known
                                                            ? "AGENT_UNAVAILABLE"
                                                            : "COORDINATOR_ONLY");
            result.add(
                    Json.convert(
                            object(
                                    "runtimeId",
                                    runtime,
                                    "agentId",
                                    id,
                                    "add",
                                    add,
                                    "multipleIdentities",
                                    adapter.equals("acp")
                                            ? yes
                                            : object(
                                                    "supported",
                                                    false,
                                                    "reasonCode",
                                                    "SINGLE_PROFILE_IDENTITY"),
                                    "configurable",
                                    object(
                                            "displayName",
                                            editable,
                                            "model",
                                            editable,
                                            "responsibility",
                                            editable)),
                            MemberCandidate.class));
        }
        return result;
    }

    public static void enrichCapabilities(Projector.View view, String runtime, JsonNode agents) {
        Map<String, MemberCandidate> candidates = new HashMap<>();
        for (MemberCandidate candidate : candidates(runtime, "", agents, view))
            candidates.put(candidate.agentId, candidate);
        for (Conversation conv : view.conversations)
            if (conv.presentation != null && conv.presentation.productId.isEmpty())
                for (JsonNode agent : agents)
                    if (text(agent, "id").equals(conv.agentId))
                        conv.presentation.productId =
                                fallback(text(agent, "productId"), text(agent, "slug"));
        for (List<Member> members : view.members.values())
            for (Member member : members) {
                MemberCandidate candidate =
                        member.actor == null ? null : candidates.get(member.actor.agentId);
                boolean coordinator = member.role.equals("coordinator"),
                        removed = member.status.equals("removed");
                JsonNode yes = object("supported", true),
                        no =
                                object(
                                        "supported",
                                        false,
                                        "reasonCode",
                                        removed
                                                ? "MEMBER_REMOVED"
                                                : coordinator
                                                        ? "COORDINATOR_IDENTITY"
                                                        : "CAPABILITY_NOT_SYNCHRONIZED");
                member.capabilities =
                        Json.convert(
                                object(
                                        "editName",
                                        removed || coordinator || candidate == null
                                                ? no
                                                : candidate.configurable.displayName,
                                        "editModel",
                                        removed
                                                ? no
                                                : coordinator
                                                        ? yes
                                                        : candidate == null
                                                                ? no
                                                                : candidate.configurable.model,
                                        "editResponsibility",
                                        removed || coordinator || candidate == null
                                                ? no
                                                : candidate.configurable.responsibility,
                                        "remove",
                                        removed || coordinator ? no : yes),
                                MemberCapabilities.class);
                if (member.configuration != null
                        && member.configuration.responsibility.source.equals("none")
                        && !coordinator
                        && candidate != null
                        && !candidate.configurable.responsibility.supported)
                    member.configuration.responsibility.source = "profile";
            }
    }

    public InteractionRefresh refreshInteractions(CallContext c, ConversationRef ref) {
        Projector.View view = service.conversationView(c, ref);
        Map<String, List<Projector.Entry>> pending = new LinkedHashMap<>();
        for (Projector.Entry entry : view.entries)
            if (entry.source().equals("store")
                    && entry.type().equals("permission")
                    && !text(entry.p, "op").equals("delete")
                    && text(entry.p, "lifecycle_status").equals("pending")
                    && fallback(
                                    text(entry.p, "root_conversation_id"),
                                    text(entry.row, "RootConversationID"))
                            .equals(ref.conversationId))
                pending.computeIfAbsent(text(entry.p, "conversation_id"), x -> new ArrayList<>())
                        .add(entry);
        if (pending.size() > 32) throw error("UNSUPPORTED");
        List<Projector.Entry> details = new ArrayList<>();
        for (Map.Entry<String, List<Projector.Entry>> owner : pending.entrySet()) {
            JsonNode response =
                    service.call(
                            c,
                            ref.runtimeId,
                            "gateway.listPendingInteractions",
                            object("conversationId", owner.getKey()));
            if (!response.isArray() || response.size() > 512) throw error("PROTOCOL_ERROR");
            for (JsonNode raw : response) {
                String kind =
                        text(raw, "interactionType").equals("question")
                                ? "question"
                                : text(raw, "interactionType").equals("approval")
                                        ? "permission"
                                        : "";
                if (kind.isEmpty()
                        || !text(raw, "conversationId").equals(owner.getKey())
                        || text(raw, "id").isEmpty()) continue;
                List<Projector.Entry> matches = new ArrayList<>();
                for (Projector.Entry entry : owner.getValue())
                    if (text(entry.p, "kind").equals(kind)
                            && equivalent(text(entry.p, "permission_id"), text(raw, "id"), kind)
                            && (text(raw, "turnId").isEmpty()
                                    || text(raw, "turnId").equals(text(entry.p, "turn_id"))))
                        matches.add(entry);
                if (matches.size() != 1) continue;
                Projector.Entry permission = matches.get(0);
                String turn = text(permission.p, "turn_id");
                Set<String> agents = originalInteractionAgents(
                        view.entries, owner.getKey(), turn, ref.conversationId);
                if (agents.size() != 1 || turn.isEmpty()) continue;
                ObjectNode props = ((ObjectNode) raw).deepCopy();
                JsonNode metadata = parse(raw.get("metadata"));
                if (metadata.isObject()) props.setAll((ObjectNode) metadata);
                // Preserve the existing store identity and actual detail fields;
                // wrapping them under props would hide all questions/options from
                // the one existing interaction normalizer.
                ObjectNode requested = props.deepCopy();
                requested.put("requestId", text(permission.p, "permission_id"));
                requested.put("kind", kind);
                requested.put("agentId", agents.iterator().next());
                if (raw.hasNonNull("expiresAtMs")) requested.set("expiresAtMs", raw.get("expiresAtMs"));
                JsonNode body =
                        object(
                                "type",
                                "CUSTOM",
                                "name",
                                "agent-gateway.interaction.requested.v1",
                                "value",
                                requested);
                JsonNode payload =
                        object(
                                "conversation_id",
                                owner.getKey(),
                                "presentation_conversation_id",
                                ref.conversationId,
                                "run_id",
                                turn,
                                "agent_id",
                                agents.iterator().next(),
                                "visibility",
                                "public",
                                "frame_type",
                                "CUSTOM",
                                "body",
                                body);
                if (Json.bytes(payload).length > 32768) continue;
                ObjectNode row =
                        object(
                                "ID",
                                permission.row.path("ID"),
                                "Source",
                                "hub",
                                "DataType",
                                "hub_frame",
                                "EntityKey",
                                "interaction-detail:" + hash(requested),
                                "RootConversationID",
                                ref.conversationId,
                                "GroupID",
                                permission.row.path("GroupID"),
                                "Payload",
                                new String(
                                        Json.bytes(payload),
                                        java.nio.charset.StandardCharsets.UTF_8));
                details.add(new Projector.Entry(row));
            }
        }
        if (recovered.size() >= 128 && !recovered.containsKey(key(ref, view.projection.generation)))
            throw error("OVERLOADED");
        recovered.put(key(ref, view.projection.generation), details);
        service.changed();
        InteractionRefresh result = new InteractionRefresh();
        result.runtimeId = ref.runtimeId;
        result.conversationId = ref.conversationId;
        result.recovered = details.size();
        return result;
    }

    static Set<String> originalInteractionAgents(List<Projector.Entry> entries,
            String owner, String turn, String root) {
        Set<String> agents = new HashSet<>();
        for (Projector.Entry entry : entries) {
            JsonNode p = entry.p;
            String originalRoot = fallback(text(p, "root_conversation_id"),
                    fallback(text(entry.row, "RootConversationID"), text(p, "conversation_id")));
            if (entry.source().equals("store") && entry.type().equals("turn")
                    && !text(p, "op").equals("delete") && originalRoot.equals(root)
                    && text(p, "conversation_id").equals(owner) && text(p, "turn_id").equals(turn)
                    && !text(p, "agent_id").isEmpty()) agents.add(text(p, "agent_id"));
        }
        return agents;
    }

    public List<Projector.Entry> interactionRows(ConversationRef ref, Projector.View view) {
        List<Projector.Entry> rows = new ArrayList<>(view.entries);
        List<Projector.Entry> extra = recovered.get(key(ref, view.projection.generation));
        if (extra != null) rows.addAll(extra);
        return rows;
    }

    private static boolean equivalent(String a, String b, String kind) {
        String prefix = kind.equals("question") ? "ques_" : "perm_";
        return (a.startsWith(prefix) ? a.substring(prefix.length()) : a)
                .equals(b.startsWith(prefix) ? b.substring(prefix.length()) : b);
    }

    private static String key(ConversationRef ref, String generation) {
        return hash(Json.tree(Arrays.asList(ref.runtimeId, ref.conversationId, generation)));
    }

    public void clear() {
        recovered.clear();
    }
}
