package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;

import java.nio.charset.StandardCharsets;
import java.util.*;

/** Pure projection of the frozen store/hub replica contract; no network or persistence. */
public final class Projector {
    public static final class Entry {
        public final JsonNode row, p;

        Entry(JsonNode row) {
            this.row = row;
            p = payload(row);
        }

        String type() {
            return text(row, "DataType");
        }

        String source() {
            return text(row, "Source");
        }

        String id() {
            return uint(row.get("ID"));
        }
    }

    public static final class View {
        public final List<Conversation> conversations = new ArrayList<>();
        public final Map<String, EffectiveConfig> configs = new LinkedHashMap<>();
        public final Map<String, List<Member>> members = new LinkedHashMap<>();
        public final List<Message> messages = new ArrayList<>();
        public final List<Turn> turns = new ArrayList<>();
        public final Map<String, List<Item>> items = new LinkedHashMap<>();
        public final List<ExecutionActivity> activities = new ArrayList<>();
        public Projection projection;
        public List<Entry> entries;
        public List<Entry> securityEntries;
    }

    private Projector() {}

    public static boolean item(String type) {
        return Arrays.asList(
                        "turn_item",
                        "text_delta",
                        "text_final",
                        "user_message",
                        "reasoning",
                        "interaction_card",
                        "error",
                        "interjection")
                .contains(type);
    }

    public static JsonNode payload(JsonNode row) {
        String source = text(row, "Source"), type = text(row, "DataType");
        if (!Arrays.asList("store", "hub", "agent").contains(source)
                || text(row, "Payload").isEmpty()
                || type.isEmpty()
                || text(row, "EntityKey").isEmpty()) {
            throw error("PROTOCOL_ERROR");
        }
        boolean known =
                Arrays.asList(
                                        "attachment",
                                        "conversation",
                                        "conversation_member",
                                        "conversation_message",
                                        "permission",
                                        "turn")
                                .contains(type)
                        || item(type);
        if (!(source.equals("store") && known
                || source.equals("hub") && type.equals("hub_frame"))) {
            return Json.object();
        }
        JsonNode p = Json.parse(text(row, "Payload").getBytes(StandardCharsets.UTF_8));
        if (!p.isObject()) {
            throw error("PROTOCOL_ERROR");
        }
        if (source.equals("store")) {
            if (type.equals("conversation_message") && !p.has("op")) {
                ((com.fasterxml.jackson.databind.node.ObjectNode) p).put("op", "upsert");
            }
            if (!Arrays.asList("upsert", "delete").contains(text(p, "op"))) {
                throw error("PROTOCOL_ERROR");
            }
            List<String> keys = new ArrayList<>(Collections.singletonList("conversation_id"));
            if (!text(p, "op").equals("delete")) {
                switch (type) {
                    case "attachment":
                        keys.add("attachment_id");
                        break;
                    case "conversation_message":
                        keys.addAll(Arrays.asList("id", "member_id"));
                        break;
                    case "conversation_member":
                        keys.add("member_id");
                        break;
                    case "permission":
                        keys.add("permission_id");
                        break;
                    case "turn":
                        keys.add("turn_id");
                        break;
                    case "conversation":
                        break;
                    default:
                        keys.addAll(Arrays.asList("turn_id", "msg_id"));
                }
            }
            for (String key : keys) {
                if (text(p, key).isEmpty()) {
                    throw error("PROTOCOL_ERROR");
                }
            }
            for (String key :
                    new String[] {
                        "deleted_at",
                        "removed_at",
                        "created_at",
                        "updated_at",
                        "last_activity_at",
                        "position",
                        "revision",
                        "message_sequence",
                        "group_config_revision"
                    }) {
                if (p.hasNonNull(key)) {
                    if (type.equals("attachment")
                            && (key.equals("created_at") || key.equals("updated_at"))) {
                        AttachmentOutboxTime.validate(p.get(key));
                    } else {
                        uint(p.get(key));
                    }
                }
            }
        }
        return p;
    }

    public static List<Block> blocks(JsonNode value) {
        JsonNode p = parse(value);
        List<Block> result = new ArrayList<>();
        String body = first(p, "text", "content");
        if (!body.isEmpty()) {
            result.add(block(body));
        }
        JsonNode parts = p.path("inputParts");
        boolean canonical = parts.isArray();
        if (!canonical) {
            parts = p.path("content");
        }
        Set<String> seen = new HashSet<>();
        if (parts.isArray()) {
            for (JsonNode part : parts) {
                if (text(part, "type").equals("text")
                        && body.isEmpty()
                        && !text(part, "text").isEmpty()) {
                    result.add(block(text(part, "text")));
                }
                String id = text(part, "attachmentId");
                if (canonical
                        && text(part, "type").equals("attachment")
                        && !id.isEmpty()
                        && seen.add(id)) {
                    result.add(
                            Json.convert(
                                    object(
                                            "kind",
                                            "attachment",
                                            "attachmentId",
                                            id,
                                            "name",
                                            fallback(text(part, "name"), "附件"),
                                            "mime",
                                            text(part, "mime")),
                                    Block.class));
                }
            }
        }
        return result;
    }

    private static Block block(String text) {
        Block b = new Block();
        b.kind = "text";
        b.text = text;
        return b;
    }

    public static Capability capability(boolean supported) {
        Capability c = new Capability();
        c.supported = supported;
        return c;
    }

    public static View project(String runtime, List<JsonNode> rows) {
        View v = new View();
        Set<String> groupRoots = new HashSet<>();
        List<Entry> raw = new ArrayList<>();
        Set<String> deleted = new HashSet<>();
        for (JsonNode row : rows) {
            Entry x = new Entry(row);
            raw.add(x);
            if (x.source().equals("store")
                    && x.type().equals("conversation")
                    && (text(x.p, "op").equals("delete")
                            || !number(x.p, "deleted_at").equals("0"))) {
                deleted.add(text(x.p, "conversation_id"));
            }
        }
        v.securityEntries = new ArrayList<>(raw);
        raw.removeIf(
                x -> {
                    for (String id :
                            new String[] {
                                text(x.p, "conversation_id"),
                                text(x.p, "root_conversation_id"),
                                text(x.p, "source_conversation_id"),
                                text(x.p, "presentation_conversation_id"),
                                text(x.row, "RootConversationID")
                            }) {
                        if (deleted.contains(id)) {
                            return true;
                        }
                    }
                    return false;
                });
        for (Entry x : raw) {
            JsonNode p = x.p;
            if (!x.source().equals("store") || text(p, "op").equals("delete")) {
                continue;
            }
            String conversation =
                    fallback(
                            text(p, "root_conversation_id"),
                            fallback(
                                    text(x.row, "RootConversationID"), text(p, "conversation_id")));
            switch (x.type()) {
                case "conversation":
                    {
                        String role = text(p, "conversation_role");
                        if (!role.equals("primary") && !role.equals("group")) {
                            continue;
                        }
                        String id = text(p, "conversation_id"),
                                mode = role.equals("group") ? "group" : "single";
                        if (mode.equals("group")) {
                            groupRoots.add(id);
                        }
                        EffectiveConfig cfg = new EffectiveConfig();
                        cfg.desired = new ConversationSettings();
                        if (!text(p, "model").isEmpty()) {
                            cfg.desired.modelId = text(p, "model");
                        }
                        if (Arrays.asList("ask", "approve-for-me", "full-access")
                                .contains(text(p, "permission_preset"))) {
                            cfg.desired.permissionPreset = text(p, "permission_preset");
                        }
                        if (!text(p, "thinking_level").isEmpty())
                            cfg.desired.thinkingLevel = text(p, "thinking_level");
                        cfg.revision = x.id();
                        cfg.application = "unknown";
                        cfg.writeVersion =
                                mode.equals("group")
                                        ? p.hasNonNull("group_config_revision")
                                                ? number(p, "group_config_revision")
                                                : ""
                                        : "cfg:"
                                                + Json.hash(
                                                                (text(p, "model")
                                                                                + "\0"
                                                                                + text(
                                                                                        p,
                                                                                        "permission_preset"))
                                                                        .getBytes(
                                                                                StandardCharsets
                                                                                        .UTF_8))
                                                        .substring(7);
                        v.configs.put(id, cfg);
                        Conversation c =
                                Json.convert(
                                        object(
                                                "runtimeId",
                                                runtime,
                                                "conversationId",
                                                id,
                                                "name",
                                                text(p, "name"),
                                                "mode",
                                                mode,
                                                "agentId",
                                                text(p, "agent_id"),
                                                "revision",
                                                x.id(),
                                                "executionState",
                                                text(p, "status").equals("running")
                                                        ? "running"
                                                        : text(p, "status").equals("session_error")
                                                                ? "error"
                                                                : "idle",
                                                "availability",
                                                "unknown",
                                                "archived",
                                                number(p, "archived").equals("1")
                                                        || p.path("archived").asBoolean(false)
                                                        || parse(p.get("extra"))
                                                                .path("archived")
                                                                .asBoolean(false),
                                                "pinned",
                                                number(p, "pinned").equals("1"),
                                                "lastActivityAt",
                                                number(p, "last_activity_at")),
                                        Conversation.class);
                        c.capabilities = new ConversationCapabilities();
                        c.capabilities.send = capability(true);
                        c.capabilities.configure =
                                capability(
                                        !text(p, "conversation_kind").equals("voice_call")
                                                && !cfg.writeVersion.isEmpty());
                        c.capabilities.members = capability(mode.equals("group"));
                        v.conversations.add(c);
                        break;
                    }
                case "conversation_member":
                    {
                        Member m = new Member();
                        m.memberId = text(p, "member_id");
                        m.actor = new Actor();
                        m.actor.kind = "unresolved";
                        if (!text(p, "agent_identity_id").isEmpty()) {
                            m.actor.kind = "agent";
                            m.actor.runtimeId = runtime;
                            m.actor.agentId = text(p, "agent_identity_id");
                        }
                        m.displayName = fallback(text(p, "identity_name"), m.memberId);
                        m.role =
                                text(p, "role").equals("coordinator")
                                        ? "coordinator"
                                        : "participant";
                        m.status =
                                !number(p, "removed_at").equals("0")
                                        ? "removed"
                                        : fallback(text(p, "status"), "active");
                        m.modelId = text(p, "model");
                        m.revision = x.id();
                        v.members.computeIfAbsent(conversation, key -> new ArrayList<>()).add(m);
                        break;
                    }
                case "conversation_message":
                    {
                        if (!number(p, "deleted_at").equals("0")) {
                            break;
                        }
                        Message m = new Message();
                        m.runtimeId = runtime;
                        m.conversationId = text(p, "conversation_id");
                        m.messageId = text(p, "id");
                        m.turnId = text(p, "turn_id");
                        m.sender = new Sender();
                        m.sender.actor = new Actor();
                        m.sender.actor.kind = "unresolved";
                        m.sender.memberId = text(p, "member_id");
                        m.sender.displayName = "Agent";
                        m.blocks =
                                parse(p.get("summary_output_json"))
                                                .path("contentRedacted")
                                                .asBoolean()
                                        ? new ArrayList<>()
                                        : blocks(p.get("summary_output_json"));
                        m.state =
                                text(p, "execution_status").equals("running")
                                        ? "streaming"
                                        : fallback(text(p, "execution_status"), "unknown");
                        m.position = number(p, "message_sequence");
                        m.createdAt = number(p, "created_at");
                        m.revision = number(p, "revision");
                        v.messages.add(m);
                        break;
                    }
                case "turn":
                    {
                        Turn t = new Turn();
                        t.runtimeId = runtime;
                        t.conversationId = conversation;
                        t.turnId = text(p, "turn_id");
                        t.state =
                                text(p, "status").equals("error")
                                        ? "failed"
                                        : fallback(text(p, "status"), "unknown");
                        t.revision = x.id();
                        t.errorCode = text(p, "error_code");
                        v.turns.add(t);
                        break;
                    }
                default:
                    break;
            }
        }
        for (Map.Entry<String, List<Member>> row : v.members.entrySet()) {
            EffectiveConfig cfg = v.configs.get(row.getKey());
            if (cfg == null) {
                continue;
            }
            for (Member m : row.getValue()) {
                m.writeVersion = cfg.writeVersion;
                // Only group roots delegate desired model ownership to their coordinator.
                // A primary retains its own model, including an absent one.
                if (groupRoots.contains(row.getKey())
                        && m.role.equals("coordinator")
                        && !m.status.equals("removed")
                        && !m.modelId.isEmpty()) {
                    cfg.desired.modelId = m.modelId;
                }
            }
        }
        for (Message m : v.messages) {
            if (m.sender.memberId.equals("__user__")) {
                m.sender.displayName = "用户";
            }
            if (m.sender.memberId.equals("__system__")) {
                m.sender.actor.kind = "system";
            }
            for (Member member :
                    v.members.getOrDefault(m.conversationId, Collections.emptyList())) {
                if (member.memberId.equals(m.sender.memberId)) {
                    m.sender.actor = member.actor;
                    m.sender.displayName = member.displayName;
                }
            }
            for (Turn t : v.turns) {
                if (t.conversationId.equals(m.conversationId) && t.turnId.equals(m.turnId)) {
                    t.messageIds.add(m.messageId);
                }
            }
            List<Item> items = new ArrayList<>();
            v.items.put(m.messageId, items);
            JsonNode bubble = Json.object();
            for (Entry x : raw) {
                if (x.type().equals("conversation_message")
                        && text(x.p, "id").equals(m.messageId)) {
                    bubble = x.p;
                }
            }
            List<Entry> candidates = new ArrayList<>();
            String first = "", last = "";
            for (Entry x : raw) {
                if (x.source().equals("store")
                        && item(x.type())
                        && text(x.p, "turn_id").equals(m.turnId)
                        && text(x.p, "conversation_id")
                                .equals(text(bubble, "source_conversation_id"))) {
                    candidates.add(x);
                    if (text(x.p, "msg_id").equals(text(bubble, "start_item_id"))) {
                        first = number(x.p, "position");
                    }
                    if (text(x.p, "msg_id").equals(text(bubble, "end_item_id"))) {
                        last = number(x.p, "position");
                    }
                }
            }
            if (!first.isEmpty() && !last.isEmpty()) {
                for (Entry x : candidates) {
                    String position = number(x.p, "position");
                    if (compare(position, first) < 0
                            || compare(position, last) > 0
                            || text(x.p, "op").equals("delete")
                            || !number(x.p, "deleted_at").equals("0")
                            || !Arrays.asList("assistant_message", "user_message")
                                    .contains(text(x.p, "kind"))) {
                        continue;
                    }
                    Item i = new Item();
                    i.itemId = text(x.p, "msg_id");
                    i.turnId = m.turnId;
                    i.messageId = m.messageId;
                    i.blocks = blocks(x.p.get("data_json"));
                    i.state = fallback(text(x.p, "status"), "unknown");
                    i.position = position;
                    i.revision = x.id();
                    items.add(i);
                }
            }
        }
        hub(runtime, raw, v);
        v.entries = raw;
        v.messages.sort(
                (a, b) -> {
                    int c = a.conversationId.compareTo(b.conversationId);
                    return c == 0 ? compare(a.position, b.position) : c;
                });
        return v;
    }

    private static boolean toolActivitySnapshot(JsonNode body) {
        if(text(body,"activityType").equals("agent-gateway.tool-activity.v1")||text(body,"activity_type").equals("agent-gateway.tool-activity.v1"))return true;
        for(JsonNode value:Arrays.asList(body,body.path("metadata"),body.path("content"),body.path("activity"),body.path("activity").path("metadata")))
            if(text(value,"activityType").equals("agent-gateway.tool.v1")||text(value,"activity_type").equals("agent-gateway.tool.v1"))return true;
        return false;
    }
    private static boolean toolActivityIdentity(JsonNode body,JsonNode data,String id) {
        if(id.isEmpty()||id.length()>256)return false;
        for(char c:id.toCharArray())if(c<32||c==127)return false;
        for(JsonNode value:Arrays.asList(body.get("toolCallId"),data.get("toolCallId"),data.get("tool_call_id")))
            if(value!=null&&(!value.isTextual()||!value.asText().equals(id)))return false;
        return true;
    }
    private static JsonNode firstToolField(JsonNode data,JsonNode state,String... keys) {
        for(String key:keys)if(data.has(key))return data.get(key);
        return state.get(keys[0]);
    }
    private static String toolActivityText(JsonNode value) {return value.isTextual()?value.asText():value.isNull()?"":new String(Json.bytes(value),StandardCharsets.UTF_8);}
    private static String toolActivityState(JsonNode value) {
        String state=value==null?"":value.asText().toLowerCase(Locale.ROOT);
        if(Arrays.asList("running","streaming").contains(state))return "running";
        if(Arrays.asList("complete","completed","done","success","succeeded","ok").contains(state))return "completed";
        if(Arrays.asList("error","failed","failure","errored","cancelled","canceled","aborted","cancel","abort","interrupted").contains(state))return "failed";
        return "";
    }

    private static void hub(String runtime, List<Entry> raw, View v) {
        Set<String> blocked = new HashSet<>();
        Map<String, List<Entry>> groups = new TreeMap<>();
        for (Entry x : raw) {
            if (x.type().equals("conversation_message")
                    && (text(x.p, "op").equals("delete")
                            || !number(x.p, "deleted_at").equals("0")
                            || parse(x.p.get("summary_output_json"))
                                    .path("contentRedacted")
                                    .asBoolean())) {
                blocked.add(
                        fallback(text(x.p, "source_conversation_id"), text(x.p, "conversation_id"))
                                + "/"
                                + text(x.p, "turn_id"));
            }
        }
        for (Entry x : raw) {
            JsonNode p = x.p, body = p.path("body");
            String child = text(p, "conversation_id"),
                    root =
                            fallback(
                                    text(p, "presentation_conversation_id"),
                                    child.equals(text(x.row, "RootConversationID")) ? child : ""),
                    run = text(p, "run_id");
            if (!x.source().equals("hub")
                    || !x.type().equals("hub_frame")
                    || !text(p, "visibility").equals("public")
                    || root.isEmpty()
                    || !root.equals(text(x.row, "RootConversationID"))
                    || run.isEmpty()
                    || (!text(body,"runId").isEmpty() && !run.equals(text(body,"runId")))
                    || (!text(x.row,"TurnID").isEmpty() && !run.equals(text(x.row,"TurnID")))
                    || (!text(p,"message_id").isEmpty() && !text(body,"messageId").isEmpty() && !text(p,"message_id").equals(text(body,"messageId")))
                    || blocked.contains(child + "/" + run)
                    || !text(body, "type").equals(text(p, "frame_type"))
                    || text(body, "role").equals("user")
                    || p.path("user_input").asBoolean()
                    || body.path("contentRedacted").asBoolean()) {
                continue;
            }
            try {
                uint(p.get("sequence"));
            } catch (BusinessException e) {
                continue;
            }
            groups.computeIfAbsent(root + "/" + child + "/" + run, key -> new ArrayList<>()).add(x);
        }
        for (List<Entry> events : groups.values()) {
            events.sort(
                    (a, b) -> {
                        int c = compare(number(a.p, "sequence"), number(b.p, "sequence"));
                        return c == 0 ? -compare(a.id(), b.id()) : c;
                    });
            Map<String, Entry> unique = new LinkedHashMap<>();
            boolean conflict = false;
            for (Entry x : events) {
                Entry old = unique.putIfAbsent(number(x.p, "sequence"), x);
                if (old != null && !old.p.equals(x.p)) {
                    conflict = true;
                }
            }
            if (conflict) {
                continue;
            }
            Map<String, ExecutionActivity> activities = new LinkedHashMap<>();
            Set<String> unprovenToolState=new HashSet<>();
            Map<String, List<Entry>> texts = new LinkedHashMap<>();
            String terminal = "";
            for (Entry x : unique.values()) {
                JsonNode p = x.p, body = p.path("body");
                String type = text(p, "frame_type"),
                        seq = number(p, "sequence"),
                        run = text(p, "run_id");
                boolean snapshot=type.equals("ACTIVITY_SNAPSHOT") && toolActivitySnapshot(body);
                boolean custom=type.equals("CUSTOM") && text(body,"name").equals("agent-gateway.tool.v1");
                JsonNode data=body;
                if(snapshot) {
                    for(JsonNode candidate:Arrays.asList(body.path("content"),body.path("snapshot"),body.path("activity").path("content"),body.path("activity").path("snapshot"),body.path("activity")))
                        if(candidate.isObject()){data=candidate;break;}
                } else if(custom) data=body.path("value");
                String toolId=fallback(text(body,"toolCallId"),fallback(text(data,"toolCallId"),text(data,"tool_call_id")));
                if((snapshot||custom)&&!toolActivityIdentity(body,data,toolId))continue;
                JsonNode state=data.path("part").path("state").isObject()?data.path("part").path("state"):data.path("state");
                JsonNode rawStatus=firstToolField(data,state,"status","toolStatus","tool_status");
                String status=toolActivityState(rawStatus);
                String kind =
                        type.startsWith("TEXT_MESSAGE_")
                                ? "text"
                                : type.startsWith("REASONING_")
                                        ? "reasoning"
                                        : type.startsWith("TOOL_CALL_") || snapshot || custom
                                                ? "tool"
                                                : type.equals("RUN_ERROR") ? "error" : "status";
                String id =
                        kind.equals("tool")
                                ? toolId
                                : kind.equals("status") || kind.equals("error")
                                        ? seq
                                        : fallback(text(p, "message_id"), text(body, "messageId"));
                if (id.isEmpty()) {
                    continue;
                }
                String key = kind + "/" + id;
                ExecutionActivity a = activities.get(key);
                if(snapshot||custom){if(status.isEmpty())unprovenToolState.add(key);else if(!status.isEmpty())unprovenToolState.remove(key);if(a==null&&status.isEmpty())continue;}
                if (a == null) {
                    a = new ExecutionActivity();
                    a.runtimeId = runtime;
                    a.conversationId =
                            fallback(
                                    text(p, "presentation_conversation_id"),
                                    text(p, "conversation_id"));
                    a.turnId = run;
                    a.activityId = text(p, "conversation_id") + "/" + run + "/" + key;
                    a.kind = kind;
                    if(kind.equals("tool"))a.toolCallId=id;
                    a.name = snapshot||custom?"":type;
                    a.state = "running";
                    a.sequence = seq;
                    activities.put(key, a);
                }
                a.frameCount++;
                a.revision = seq;
                if (kind.equals("text") || kind.equals("reasoning")) {
                    if (body.path("delta").isTextual()) {
                        a.text =
                                (body.path("replace").asBoolean() ? "" : a.text)
                                        + text(body, "delta");
                    }
                    if (type.endsWith("_END")) {
                        a.state = "completed";
                    }
                    if (type.equals("REASONING_MESSAGE_END") && !text(body, "content").isEmpty()) {
                        a.text = text(body, "content");
                    }
                } else if (kind.equals("tool")) {
                    if(snapshot||custom){
                        a.name=fallback(text(data,"toolCallName"),fallback(text(data,"toolName"),fallback(text(data,"tool_name"),fallback(text(data,"name"),a.name))));
                        JsonNode input=firstToolField(data,state,"input","args");if(input!=null)a.text=toolActivityText(input);
                        JsonNode output=firstToolField(data,state,"output");if(output!=null)a.result=toolActivityText(output);
                        JsonNode failure=firstToolField(data,state,"error");
                        if(failure!=null){a.result=toolActivityText(failure);a.state="failed";}
                        else if(!status.isEmpty()&&(a.state.equals("running")||!status.equals("running")))a.state=status;
                    }
                    a.name = fallback(text(body, "toolCallName"), a.name);
                    if (type.equals("TOOL_CALL_ARGS")) {
                        a.text += text(body, "delta");
                    }
                    if (type.equals("TOOL_CALL_RESULT")) {
                        a.result =
                                new String(Json.bytes(body.get("content")), StandardCharsets.UTF_8);
                        a.state = body.path("isError").asBoolean() ? "failed" : "completed";
                    }
                    if (type.equals("TOOL_CALL_END")) {
                        a.state = "completed";
                    }
                } else {
                    a.text = text(body, "message");
                    a.state = kind.equals("error") ? "failed" : "completed";
                }
                if (kind.equals("text")) {
                    texts.computeIfAbsent(id, ignored -> new ArrayList<>()).add(x);
                }
                if (type.equals("RUN_FINISHED")) {
                    terminal = "completed";
                }
                if (type.equals("RUN_ERROR")) {
                    terminal = "failed";
                }
            }
            for (Map.Entry<String,ExecutionActivity> activityEntry : activities.entrySet()) {
                if(unprovenToolState.contains(activityEntry.getKey()))continue;
                ExecutionActivity a=activityEntry.getValue();
                if (!terminal.isEmpty() && a.state.equals("running")) {
                    a.state = terminal;
                }
                v.activities.add(a);
            }
            for (Map.Entry<String, List<Entry>> text : texts.entrySet()) {
                Entry start = null;
                String content = "", revision = "0";
                boolean ended = false;
                for (Entry x : text.getValue()) {
                    String type = Values.text(x.p, "frame_type");
                    JsonNode body = x.p.path("body");
                    if (type.equals("TEXT_MESSAGE_START")
                            && Values.text(body, "role").equals("assistant")) {
                        start = x;
                    }
                    if (type.equals("TEXT_MESSAGE_CONTENT")) {
                        content =
                                (body.path("replace").asBoolean() ? "" : content)
                                        + Values.text(body, "delta");
                    }
                    if (type.equals("TEXT_MESSAGE_END")) {
                        ended = true;
                    }
                    if (compare(x.id(), revision) > 0) {
                        revision = x.id();
                    }
                }
                if (start == null || content.isEmpty()) {
                    continue;
                }
                JsonNode p = start.p;
                String child = Values.text(p, "conversation_id"),
                        root = fallback(Values.text(p, "presentation_conversation_id"), child),
                        run = Values.text(p, "run_id"),
                        nativeId = text.getKey();
                String item = child + (nativeId.startsWith("msg_") ? ":" : ":msg_") + nativeId;
                List<Message> owners = new ArrayList<>();
                boolean candidates = false;
                for (Message m : v.messages) {
                    if (!m.conversationId.equals(root)
                            || !m.turnId.equals(run)
                            || m.sender.memberId.equals("__user__")) {
                        continue;
                    }
                    for (Entry x : raw) {
                        if (!x.type().equals("conversation_message")
                                || !Values.text(x.p, "id").equals(m.messageId)
                                || !Values.text(x.p, "source_conversation_id").equals(child)) {
                            continue;
                        }
                        candidates = true;
                        if (Values.text(x.p, "start_item_id").equals(item)
                                || Values.text(x.p, "end_item_id").equals(item)
                                || Values.text(x.p, "start_item_id").isEmpty()
                                        && Values.text(x.p, "end_item_id").isEmpty()
                                        && m.blocks.isEmpty()
                                        && Arrays.asList("streaming", "pending")
                                                .contains(m.state)) {
                            owners.add(m);
                        }
                    }
                }
                if (owners.size() == 1) {
                    Message m = owners.get(0);
                    if (m.blocks.isEmpty()
                            && Arrays.asList("streaming", "pending").contains(m.state)) {
                        m.blocks = new ArrayList<>(Collections.singletonList(block(content)));
                        m.revision = revision;
                    }
                    continue;
                }
                if (candidates) {
                    continue;
                }
                Message m = new Message();
                m.runtimeId = runtime;
                m.conversationId = root;
                m.messageId = "live:" + child + ":" + run + ":" + nativeId;
                m.turnId = run;
                m.sender = new Sender();
                m.sender.actor = new Actor();
                m.sender.actor.kind = "unresolved";
                m.sender.displayName = "Agent";
                m.blocks.add(block(content));
                m.state = ended ? "completed" : "streaming";
                m.position = number(p, "sequence");
                m.createdAt = number(p, "timestamp");
                m.revision = revision;
                v.messages.add(m);
                Item i = new Item();
                i.itemId = item;
                i.turnId = run;
                i.messageId = m.messageId;
                i.blocks.add(block(content));
                i.state = m.state;
                i.position = m.position;
                i.revision = revision;
                v.items.put(m.messageId, new ArrayList<>(Collections.singletonList(i)));
            }
        }
    }
}
