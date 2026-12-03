package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.Await;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;

import java.util.*;
import java.util.concurrent.locks.ReentrantLock;

/** Public interaction cards are actionable only with a unique local write fence. */
public final class Interactions {
    public static final class Native {
        public final Interaction value = new Interaction();
        String id, fingerprint;
        final Map<String, String> replies = new LinkedHashMap<>();
        final Map<String, Map<String, String>> values = new LinkedHashMap<>();
    }

    private final BusinessService service;
    private final ReentrantLock gate = new ReentrantLock();
    private final Map<String, Receipt> receipts = new HashMap<>();

    private static final class Receipt {
        String hash;
        InteractionResponse result;
        BusinessException error;
    }

    public Interactions(BusinessService service) {
        this.service = service;
    }

    public static String decision(String v) {
        switch (v.toLowerCase(Locale.ROOT).replace('_', '-')) {
            case "allow":
            case "allow-once":
            case "allowonce":
            case "once":
            case "proceed":
            case "proceed-once":
                return "allow-once";
            case "allow-session":
            case "allowsession":
            case "session":
            case "proceed-session":
                return "allow-session";
            case "allow-persistent":
            case "allowpersistent":
            case "persistent":
                return "allow-persistent";
            case "allow-always":
            case "allowalways":
            case "always":
            case "proceed-always":
            case "proceed-always-and-save":
                return "allow-always";
            case "allow-global":
            case "allowglobal":
            case "global":
            case "proceed-global":
                return "allow-global";
            case "deny":
            case "reject":
            case "reject-once":
            case "rejectonce":
            case "reject-always":
            case "rejectalways":
            case "cancel":
            case "cancelled":
                return "deny";
            default:
                return "";
        }
    }

    public static String[] lifecycle(String status, String outcome) {
        String v = fallback(outcome, status);
        switch (v) {
            case "approved":
            case "denied":
            case "replied":
            case "dismissed":
            case "cancelled":
            case "auto_approved":
            case "auto_denied":
                return new String[] {"resolved", v};
            case "expired":
                return new String[] {"expired", v};
            case "rejected":
                return new String[] {"resolved", "denied"};
            case "pending":
            case "resolving":
            case "resolved":
            case "orphaned":
                return new String[] {v, ""};
            default:
                return new String[] {"unknown", ""};
        }
    }

    private static boolean equivalent(String a, String b, String kind) {
        String prefix = kind.equals("question") ? "ques_" : "perm_";
        return (a.startsWith(prefix) ? a.substring(prefix.length()) : a)
                .equals(b.startsWith(prefix) ? b.substring(prefix.length()) : b);
    }

    private static JsonNode array(JsonNode... candidates) {
        for (JsonNode c : candidates) {
            if (c != null && c.isArray()) {
                return c;
            }
        }
        return Json.array();
    }

    public static List<Native> project(String runtime, List<Projector.Entry> rows) {
        return project(runtime, rows, Json.array());
    }

    public static List<Native> project(String runtime, List<Projector.Entry> rows, JsonNode catalog) {
        List<Native> out = new ArrayList<>();
        for (Projector.Entry frame : rows) {
            JsonNode p = frame.p, body = p.path("body");
            String owner = text(p, "conversation_id"),
                    run = text(p, "run_id"),
                    root = fallback(text(p, "presentation_conversation_id"), owner);
            if (!frame.source().equals("hub")
                    || !frame.type().equals("hub_frame")
                    || !text(p, "visibility").equals("public")
                    || owner.isEmpty()
                    || run.isEmpty()
                    || !root.equals(text(frame.row, "RootConversationID"))
                    || !text(body, "type").equals(text(p, "frame_type"))) {
                continue;
            }
            List<JsonNode> requests = new ArrayList<>();
            if (text(p, "frame_type").equals("CUSTOM")
                    && Arrays.asList(
                                    "agent-gateway.interaction.requested.v1",
                                    "interaction.requested")
                            .contains(text(body, "name"))) {
                requests.add(body.path("value"));
            }
            JsonNode interrupts =
                    text(p, "frame_type").equals("STATE_SNAPSHOT")
                            ? body.path("snapshot").path("pendingInterrupts")
                            : text(p, "frame_type").equals("RUN_FINISHED")
                                            && text(body.path("outcome"), "type")
                                                    .equals("interrupt")
                                    ? body.path("outcome").path("interrupts")
                                    : Json.array();
            if (interrupts.isArray()) {
                for (JsonNode interrupt : interrupts) {
                    JsonNode metadata = parse(interrupt.get("metadata"));
                    ObjectNode props = metadata.isObject() ? metadata.deepCopy() : Json.object();
                    interrupt
                            .fields()
                            .forEachRemaining(
                                    e -> {
                                        if (!props.has(e.getKey())) {
                                            props.set(e.getKey(), e.getValue());
                                        }
                                    });
                    String reason = text(interrupt, "reason");
                    if (reason.equals("confirmation")) {
                        props.put("kind", "permission");
                    } else if (reason.equals("input_required") || reason.equals("question.asked")) {
                        props.put("kind", "question");
                    } else {
                        continue;
                    }
                    requests.add(props);
                }
            }
            for (JsonNode props : requests) {
                String id = first(props, "requestId", "requestID", "id"),
                        kind = text(props, "kind").equals("question") ? "question" : "permission";
                if (id.isEmpty()
                        || !first(props, "conversationId", "conversation_id").isEmpty()
                                && !first(props, "conversationId", "conversation_id").equals(owner)
                        || !first(props, "runId", "turnId").isEmpty()
                                && !first(props, "runId", "turnId").equals(run)) {
                    continue;
                }
                Native n = new Native();
                Interaction i = n.value;
                n.id = id;
                i.runtimeId = runtime;
                i.conversationId = root;
                i.interactionId = id;
                i.turnId = run;
                i.kind = kind;
                i.state = "pending";
                i.deliveryState = "unknown";
                i.title = first(props, "title", "message", "permission");
                i.revision = frame.id();
                i.ownerConversationId = owner;
                i.agentId = text(p, "agent_id");
                i.allowSkip =
                        !props.path("allowSkip").isBoolean() || props.path("allowSkip").asBoolean();
                JsonNode meta = props.path("metadata"), request = meta.path("request");
                if (!request.isObject() || request.isEmpty()) {
                    request = props.path("lookup").path("request");
                }
                if (!request.isObject() || request.isEmpty()) {
                    request = props.path("request");
                }
                for (JsonNode raw :
                        array(
                                meta.get("allowedDecisions"),
                                request.get("availableDecisions"),
                                meta.get("options"),
                                request.get("allowedDecisions"),
                                props.get("options"),
                                props.get("allowedDecisions"))) {
                    String
                            oid =
                                    raw.isTextual()
                                            ? raw.asText()
                                            : first(raw, "id", "optionId", "value", "kind"),
                            reply = decision(text(raw, "kind")),
                            byId = decision(oid);
                    if (!reply.isEmpty() && !byId.isEmpty() && !reply.equals(byId)) {
                        continue;
                    }
                    reply = fallback(reply, byId);
                    if (oid.isEmpty()
                            || reply.isEmpty()
                            || oid.startsWith("host:")
                            || n.replies.containsKey(oid)) {
                        continue;
                    }
                    n.replies.put(oid, reply);
                    InteractionOption option = new InteractionOption();
                    option.optionId = oid;
                    option.label = fallback(first(raw, "label", "name"), oid);
                    option.kind = text(raw, "kind");
                    i.options.add(option);
                }
                boolean valid = true;
                int index = 0;
                for (JsonNode raw : array(props.get("questions"), meta.get("questions"))) {
                    String qid =
                            fallback(
                                    first(raw, "id", "questionId", "questionID"),
                                    "question-" + (++index));
                    if (n.values.containsKey(qid)) {
                        valid = false;
                        break;
                    }
                    Map<String, String> values = new LinkedHashMap<>();
                    n.values.put(qid, values);
                    Question q = new Question();
                    q.questionId = qid;
                    q.title =
                            raw.isTextual()
                                    ? raw.asText()
                                    : first(raw, "question", "text", "title", "label");
                    q.maxSelections = 1;
                    q.allowTextWithSelection = false;
                    if (raw.path("isSecret").isBoolean())
                        q.isSecret = raw.path("isSecret").asBoolean();
                    if (raw.path("placeholder").isTextual())
                        q.placeholder = text(raw, "placeholder");
                    q.allowText = true;
                    q.allowMultiple = raw.path("multiple").asBoolean(false);
                    q.required =
                            !raw.path("required").isBoolean() || raw.path("required").asBoolean();
                    for (String key : new String[] {"allowCustom", "allow_custom", "custom"}) {
                        if (raw.path(key).isBoolean()) {
                            q.allowText = raw.path(key).asBoolean();
                            break;
                        }
                    }
                    Set<String> answers = new HashSet<>();
                    for (JsonNode option : array(raw.get("options"))) {
                        String answer =
                                option.isTextual()
                                        ? option.asText()
                                        : first(
                                                option,
                                                "value",
                                                "label",
                                                "text",
                                                "title",
                                                "name",
                                                "id",
                                                "optionId");
                        if (answer.isEmpty() || !answers.add(answer)) {
                            continue;
                        }
                        String
                                oid =
                                        option.isTextual()
                                                ? option.asText()
                                                : fallback(
                                                        first(option, "id", "optionId", "value"),
                                                        answer),
                                base = oid;
                        for (int suffix = 2; values.containsKey(oid); suffix++) {
                            oid = base + "-" + suffix;
                        }
                        values.put(oid, answer);
                        InteractionOption item = new InteractionOption();
                        item.optionId = oid;
                        item.label = fallback(first(option, "label", "text"), answer);
                        q.options.add(item);
                    }
                    i.questions.add(q);
                }
                if (!valid) {
                    i.questions.clear();
                }
                boolean removed = false;
                for (Projector.Entry x : rows) {
                    JsonNode v = x.p;
                    if (x.source().equals("store")
                            && x.type().equals("permission")
                            && text(v, "conversation_id").equals(owner)
                            && (text(v, "turn_id").isEmpty() || text(v, "turn_id").equals(run))
                            && equivalent(text(v, "permission_id"), id, kind)) {
                        if (text(v, "op").equals("delete")) {
                            removed = true;
                            break;
                        }
                        n.id = text(v, "permission_id");
                        String persistedAgent = text(v, "agent_id");
                        boolean different = !persistedAgent.isEmpty() && !i.agentId.isEmpty()
                                && !persistedAgent.equals(i.agentId);
                        String permissionRoot = fallback(text(v, "root_conversation_id"),
                                fallback(text(x.row, "RootConversationID"), text(v, "conversation_id")));
                        boolean alias = different && text(v, "turn_id").equals(run)
                                && permissionRoot.equals(root) && text(v, "kind").equals(kind)
                                && sameOriginalAgentAlias(rows, catalog, root, owner, run, i.agentId, persistedAgent);
                        boolean conflict = different && !alias;
                        if (!alias) i.agentId = fallback(persistedAgent, i.agentId);
                        String[] state = lifecycle(text(v, "lifecycle_status"), text(v, "action"));
                        i.state = conflict ? "unknown" : state[0];
                        i.outcome = state[1];
                        i.deliveryState = fallback(text(v, "delivery_status"), "unknown");
                        if (compare(x.id(), i.revision) > 0) {
                            i.revision = x.id();
                        }
                    }
                }
                if (removed) {
                    continue;
                }
                boolean actionable =
                        !i.state.equals("unknown") && !i.agentId.isEmpty()
                                && (kind.equals("permission")
                                        ? !i.options.isEmpty()
                                        : !i.questions.isEmpty());
                for (Projector.Entry x : rows) {
                    JsonNode v = x.p;
                    if (x.source().equals("store")
                            && x.type().equals("turn")
                            && text(v, "conversation_id").equals(owner)
                            && text(v, "turn_id").equals(run)
                            && (text(v, "op").equals("delete")
                                    || !text(v, "status").equals("active"))) {
                        actionable = false;
                    }
                    if (x.type().equals("conversation_member")
                            && text(v, "agent_identity_id").equals(i.agentId)
                            && text(v, "conversation_id").equals(root)
                            && (text(v, "op").equals("delete")
                                    || !number(v, "removed_at").equals("0")
                                    || text(v, "status").equals("suspended"))) {
                        actionable = false;
                    }
                    if (x.source().equals("hub")
                            && text(v, "visibility").equals("public")
                            && text(v, "conversation_id").equals(owner)
                            && text(v, "run_id").equals(run)) {
                        JsonNode b = v.path("body");
                        if (Arrays.asList(
                                        "agent-gateway.interaction.resolved.v1",
                                        "interaction.resolved")
                                .contains(text(b, "name"))) {
                            JsonNode resolution = b.path("value");
                            if (equivalent(
                                    first(
                                            resolution,
                                            "requestId",
                                            "requestID",
                                            "id",
                                            "permissionId",
                                            "questionId"),
                                    id,
                                    kind)) {
                                String[] state =
                                        lifecycle(
                                                text(resolution, "status"),
                                                text(resolution, "outcome"));
                                if (!state[0].equals("unknown")) {
                                    i.state = state[0];
                                    i.outcome = state[1];
                                }
                            }
                        }
                    }
                }
                String expiry = first(props, "expiresAtMs", "expiresAt");
                if (!expiry.isEmpty()) {
                    try {
                        expiry = uint(Json.tree(expiry));
                    } catch (BusinessException error) {
                        try {
                            expiry =
                                    String.valueOf(
                                            java.time.OffsetDateTime.parse(expiry)
                                                    .toInstant()
                                                    .toEpochMilli());
                        } catch (RuntimeException invalid) {
                            actionable = false;
                        }
                    }
                    i.expiresAt = expiry;
                }
                JsonNode fingerprint =
                        object(
                                "owner", owner, "turn", run, "id", n.id, "agent", i.agentId,
                                "props", props);
                n.fingerprint = hash(fingerprint);
                if (actionable) {
                    i.writeVersion = "interaction:" + n.fingerprint;
                }
                boolean duplicate = false;
                for (int j = 0; j < out.size(); j++) {
                    Native old = out.get(j);
                    if (old.value.ownerConversationId.equals(owner)
                            && old.value.turnId.equals(run)
                            && old.value.kind.equals(kind)
                            && equivalent(old.id, n.id, kind)) {
                        duplicate = true;
                        if (!old.fingerprint.equals(n.fingerprint)) {
                            old.value.state = "unknown";
                            old.value.writeVersion = "";
                        } else if (compare(i.revision, old.value.revision) > 0) {
                            out.set(j, n);
                        }
                    }
                }
                if (!duplicate) {
                    out.add(n);
                }
            }
        }
        // Store permission facts may arrive without an ephemeral public hub frame.
        // Expose only their original identity/lifecycle; details and write authority
        // must still come from the explicit original-owner refresh pipeline.
        for (Projector.Entry entry : rows) {
            JsonNode p = entry.p;
            if (!entry.source().equals("store") || !entry.type().equals("permission")
                    || text(p, "op").equals("delete")) continue;
            String owner = text(p, "conversation_id"), turn = text(p, "turn_id"),
                    id = text(p, "permission_id"), kind = text(p, "kind"),
                    root = fallback(text(p, "root_conversation_id"),
                            fallback(text(entry.row, "RootConversationID"), owner));
            if (owner.isEmpty() || root.isEmpty() || turn.isEmpty() || id.isEmpty()
                    || !Arrays.asList("permission", "question").contains(kind)) continue;
            boolean found = false;
            for (Native n : out) {
                if (n.value.ownerConversationId.equals(owner) && n.value.turnId.equals(turn)
                        && n.value.kind.equals(kind) && equivalent(n.id, id, kind)) found = true;
            }
            if (found) continue;
            Native n = new Native(); n.id = id;
            Interaction i = n.value;
            i.runtimeId = runtime; i.conversationId = root; i.ownerConversationId = owner;
            i.interactionId = id; i.turnId = turn; i.kind = kind;
            String[] state = lifecycle(text(p, "lifecycle_status"), text(p, "action"));
            i.state = state[0]; i.outcome = state[1]; i.agentId = text(p, "agent_id");
            i.title = kind.equals("question") ? "Agent question" : "Permission requested";
            i.revision = entry.id(); i.deliveryState = fallback(text(p, "delivery_status"), "unknown");
            i.unavailableReason = "DETAIL_NOT_SYNCHRONIZED";
            out.add(n);
        }
        return out;
    }

    // A native adapter name is accepted only as a catalog-backed alias of the
    // one Agent in this exact original owner/Turn; never as an inferred default.
    private static boolean sameOriginalAgentAlias(List<Projector.Entry> rows, JsonNode catalog,
            String root, String owner, String turn, String canonical, String alias) {
        if (catalog == null || !catalog.isArray()) return false;
        Set<String> agents = new HashSet<>(), aliases = new HashSet<>();
        int matchingCatalogRows = 0;
        for (JsonNode item : catalog) {
            String id = fallback(text(item, "id"), text(item, "agentInstanceId"));
            if (id.equals(alias) && !id.equals(canonical)) return false;
            if (id.equals(canonical)) {
                matchingCatalogRows++;
                String type = fallback(text(item, "type"), text(item, "adapterType"));
                if (!type.isEmpty()) aliases.add(type);
            }
        }
        boolean ownMember = false, ownRoster = false, foreignMember = false;
        for (Projector.Entry entry : rows) {
            JsonNode p = entry.p;
            if (!entry.source().equals("store")) continue;
            if (entry.type().equals("turn") && !text(p, "op").equals("delete")
                    && text(p, "conversation_id").equals(owner) && text(p, "turn_id").equals(turn)) {
                String rowRoot = fallback(text(p, "root_conversation_id"), text(entry.row, "RootConversationID"));
                if (!rowRoot.equals(root)) return false;
                String id = text(p, "agent_id"); if (!id.isEmpty()) agents.add(id);
            }
            if (entry.type().equals("conversation_member")) {
                boolean sameRoot = text(p, "conversation_id").equals(root);
                if (sameRoot) ownRoster = true;
                if (text(p, "agent_identity_id").equals(canonical)) {
                    if (!sameRoot) foreignMember = true;
                    else {
                        if (text(p, "op").equals("delete") || !number(p, "removed_at").equals("0")
                                || Arrays.asList("removed", "suspended").contains(text(p, "status"))) return false;
                        ownMember = true;
                    }
                }
            }
        }
        return agents.size() == 1 && agents.contains(canonical) && matchingCatalogRows == 1
                && aliases.size() == 1 && aliases.contains(alias)
                && (!(ownRoster || foreignMember) || ownMember);
    }

    public Snapshot<List<Interaction>> list(CallContext ctx, InteractionQuery request) {
        if (!request.state.isEmpty() && !Arrays.asList("pending", "all").contains(request.state)) {
            throw error("INVALID_ARGUMENT");
        }
        BusinessService.Target target = service.catalog(ctx, request.runtimeId);
        Projector.View view = service.conversationView(ctx, request);
        if (!service.current(target)) throw error("SYNC_NOT_READY");
        List<Interaction> out = new ArrayList<>();
        for (Native n :
                project(request.runtimeId, service.presentations.interactionRows(request, view), target.agents)) {
            if (n.value.conversationId.equals(request.conversationId)
                    && (request.state.equals("all") || n.value.state.equals("pending"))) {
                out.add(n.value);
            }
        }
        return BusinessService.snapshot(out, view.projection);
    }

    public InteractionResponse respond(
            CallContext ctx,
            ConversationRef request,
            String id,
            String version,
            String kind,
            String option,
            QuestionRequest answer) {
        Await.lock(ctx, gate, service.life);
        try {
            BusinessService.Target target = service.catalog(ctx, request.runtimeId);
            Projector.View view = service.conversationView(ctx, request);
            if (!service.current(target)) throw error("SYNC_NOT_READY");
            Native selected = null;
            for (Native n :
                    project(
                            request.runtimeId,
                            service.presentations.interactionRows(request, view), target.agents)) {
                if (n.value.conversationId.equals(request.conversationId)
                        && n.value.interactionId.equals(id)) {
                    if (selected != null) {
                        throw error("CONFLICT");
                    }
                    selected = n;
                }
            }
            if (selected == null) {
                throw error("SYNC_NOT_READY");
            }
            Interaction i = selected.value;
            if (!i.state.equals("pending")
                    || i.writeVersion.isEmpty()
                    || !version.equals(i.writeVersion)
                    || !i.expiresAt.isEmpty()
                            && compare(i.expiresAt, String.valueOf(System.currentTimeMillis()))
                                    <= 0) {
                throw error("CONFLICT");
            }
            if (!kind.equals(i.kind)) {
                throw error("INVALID_ARGUMENT");
            }
            ObjectNode params =
                    object(
                            "agentId",
                            i.agentId,
                            "conversationId",
                            i.ownerConversationId,
                            "turnId",
                            i.turnId);
            String method;
            if (kind.equals("permission")) {
                String reply = selected.replies.get(option);
                if (reply == null) {
                    throw error("INVALID_ARGUMENT");
                }
                method = "gateway.respondPermission";
                params.put("permissionId", selected.id).put("reply", reply);
            } else {
                method = "gateway.respondInteraction";
                params.put("questionId", selected.id);
                if (answer == null || answer.answer == null || answer.answer.answers == null) {
                    throw error("INVALID_ARGUMENT");
                }
                if (answer.answer.skip) {
                    if (!i.allowSkip || !answer.answer.answers.isEmpty()) {
                        throw error("INVALID_ARGUMENT");
                    }
                    params.put("rejected", true);
                } else {
                    Map<String, QuestionAnswer> given = new HashMap<>();
                    for (QuestionAnswer a : answer.answer.answers) {
                        if (a == null
                                || a.questionId.isEmpty()
                                || !selected.values.containsKey(a.questionId)
                                || given.put(a.questionId, a) != null) {
                            throw error("INVALID_ARGUMENT");
                        }
                    }
                    ArrayNode answers = Json.array();
                    boolean nonempty = false;
                    for (Question q : i.questions) {
                        QuestionAnswer a = given.get(q.questionId);
                        if (a == null) {
                            a = new QuestionAnswer();
                        }
                        List<String> values = new ArrayList<>();
                        Set<String> seen = new HashSet<>();
                        if (a.optionIds == null) {
                            throw error("INVALID_ARGUMENT");
                        }
                        for (String oid : a.optionIds) {
                            String value = selected.values.get(q.questionId).get(oid);
                            if (value == null || !seen.add(oid)) {
                                throw error("INVALID_ARGUMENT");
                            }
                            values.add(value);
                        }
                        if (values.size() > 1 && !q.allowMultiple
                                || a.text != null && !a.text.trim().isEmpty() && !q.allowText) {
                            throw error("INVALID_ARGUMENT");
                        }
                        if (a.text != null && !a.text.trim().isEmpty()) {
                            values.add(a.text.trim());
                        }
                        if (values.size() > 1) {
                            throw error("UNSUPPORTED");
                        }
                        if (values.isEmpty()) {
                            if (q.required) {
                                throw error("INVALID_ARGUMENT");
                            }
                            answers.add("");
                        } else {
                            answers.add(values.get(0));
                            nonempty = true;
                        }
                    }
                    if (!nonempty) {
                        throw error("INVALID_ARGUMENT");
                    }
                    params.set("answers", answers);
                    params.put("rejected", false);
                }
            }
            String
                    key =
                            hash(
                                    object(
                                            "runtime",
                                            request.runtimeId,
                                            "owner",
                                            i.ownerConversationId,
                                            "turn",
                                            i.turnId,
                                            "id",
                                            selected.id,
                                            "version",
                                            version)),
                    hash = hash(params);
            Receipt prior = receipts.get(key);
            if (prior != null) {
                if (!hash.equals(prior.hash)) {
                    throw error("CONFLICT");
                }
                if (prior.error != null) {
                    throw prior.error;
                }
                return Json.convert(Json.tree(prior.result), InteractionResponse.class);
            }
            if (receipts.size() >= 1000) {
                throw error("OVERLOADED");
            }
            Receipt receipt = new Receipt();
            receipt.hash = hash;
            receipts.put(key, receipt);
            try {
                JsonNode raw = service.call(ctx, request.runtimeId, method, params);
                String[] state = lifecycle(text(raw, "status"), text(raw, "outcome"));
                if (!text(raw, "interactionId").equals(selected.id)
                        || text(raw, "status").isEmpty()
                        || state[0].equals("unknown")) {
                    throw new BusinessException("PROTOCOL_ERROR", "unknown");
                }
                if (kind.equals("permission") && text(raw, "status").equals("replied")) {
                    state[1] =
                            decision(text(raw, "selectedOptionId")).equals("deny")
                                    ? "denied"
                                    : "approved";
                }
                InteractionResponse out = new InteractionResponse();
                out.interactionId = id;
                out.state =
                        Arrays.asList("pending", "resolving").contains(state[0])
                                ? "pending"
                                : "applied";
                out.status = text(raw, "status");
                out.outcome = state[1];
                out.selectedOptionId = text(raw, "selectedOptionId");
                out.resolvedAt = text(raw, "resolvedAt");
                out.isAuto = raw.path("isAuto").asBoolean();
                receipt.result = Json.convert(Json.tree(out), InteractionResponse.class);
                return out;
            } catch (BusinessException e) {
                receipt.error = e;
                throw e;
            }
        } finally {
            gate.unlock();
        }
    }
}
