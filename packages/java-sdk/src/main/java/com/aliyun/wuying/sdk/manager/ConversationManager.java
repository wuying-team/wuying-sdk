package com.aliyun.wuying.sdk.manager;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.admin.*;
import com.aliyun.wuying.sdk.internal.business.*;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;

import java.util.*;
import java.util.concurrent.CompletionStage;

public final class ConversationManager extends BaseManager {
    public ConversationManager(BusinessService service) {
        super(service);
    }

    private static void config(ConversationSettings settings) {
        if (settings == null) {
            return;
        }
        if (settings.permissionPreset != null
                        && !Arrays.asList("ask", "approve-for-me", "full-access")
                                .contains(settings.permissionPreset)
                || settings.modelId != null && settings.modelId.trim().isEmpty()
                || settings.thinkingLevel != null && settings.thinkingLevel.trim().isEmpty()) {
            throw invalid();
        }
    }

    public CompletionStage<CreatedConversation> createConversation(
            CreateRequest request, CallContext ctx) {
        return createConversation(request, null, ctx);
    }

    public CompletionStage<CreatedConversation> createConversation(
            CreateRequest request, MutationOptions options, CallContext ctx) {
        return mutation(
                request,
                options,
                ctx,
                "conversation.create",
                "gateway.newSession",
                CreatedConversation.class,
                this::create);
    }

    private CreatedConversation create(CallContext ctx, CreateRequest r) {
        if (empty(r.runtimeId)
                || r.name == null
                || r.name.trim().isEmpty()
                || !Arrays.asList("single", "group").contains(r.mode)
                || r.members == null) {
            throw invalid();
        }
        config(r.config);
        if (r.members.size() > 128) throw invalid();
        for (CreateMember member : r.members)
            if (member == null || empty(member.agentId)) throw invalid();
        if (r.mode.equals("group")
                && (r.members.isEmpty() || r.config != null && r.config.modelId != null)) {
            if (empty(r.coordinatorAgentId)) {
                List<String> candidates = new ArrayList<>();
                for (JsonNode agent : service.catalog(ctx, r.runtimeId).agents) {
                    JsonNode routing = agent.path("routing");
                    if (text(routing, "role").equals("primary")
                            && text(routing, "mode").equals("direct")
                            && text(routing, "primaryAgentId").equals(text(agent, "id"))
                            && agent.path("enabled").asBoolean()
                            && agent.path("available").asBoolean())
                        candidates.add(text(agent, "id"));
                }
                if (candidates.size() == 1) r.coordinatorAgentId = candidates.get(0);
                if (empty(r.coordinatorAgentId)) {
                    throw error("UNSUPPORTED");
                }
            }
            boolean found = false;
            for (CreateMember m : r.members) {
                found |= r.coordinatorAgentId.equals(m.agentId);
            }
            if (!found) {
                CreateMember m = new CreateMember();
                m.agentId = r.coordinatorAgentId;
                r.members.add(m);
            }
        }
        String id = UUID.randomUUID().toString();
        ObjectNode p =
                object(
                        "schemaVersion",
                        1,
                        "conversationId",
                        id,
                        "title",
                        r.name,
                        "conversationMode",
                        r.mode);
        if (!empty(r.workspaceId))
            p.set("workspaceSelection", object("workspaceRef", r.workspaceId));
        if (r.mode.equals("single")) {
            if (empty(r.agentId) || !r.members.isEmpty() || !empty(r.coordinatorAgentId)) {
                throw invalid();
            }
            p.put("agentId", r.agentId);
            if (!empty(r.subAgentId)) p.put("subAgentId", r.subAgentId);
        } else {
            if (r.members.isEmpty() || !empty(r.agentId)) {
                throw invalid();
            }
            ArrayNode members = Json.array();
            Set<String> seen = new HashSet<>();
            if (r.members.size() > 128) throw invalid();
            for (CreateMember m : r.members) {
                if (m == null
                        || empty(m.agentId)
                        || !empty(m.clientMemberKey) && !seen.add(m.clientMemberKey)) {
                    throw invalid();
                }
                ObjectNode member = object("agentId", m.agentId);
                ObjectNode card = Json.object();
                if (!empty(m.clientMemberKey))
                    card.put("wuyingSdkClientMemberKey", m.clientMemberKey);
                if (m.responsibility != null)
                    card.put("description", responsibility(m.responsibility));
                member.set("agentCard", card);
                if (!empty(m.modelId)) member.put("model", m.modelId);
                if (!empty(m.displayName)) {
                    member.put("identityName", m.displayName);
                }
                if (m.agentId.equals(r.coordinatorAgentId)) {
                    member.put("memberRole", "primary_receiver");
                    if (r.config != null && r.config.modelId != null)
                        member.put("model", r.config.modelId);
                }
                members.add(member);
            }
            ObjectNode group = object("members", members);
            if (!empty(r.coordinatorAgentId)) {
                group.put("coordinatorAgentId", r.coordinatorAgentId);
            }
            p.set("group", group);
        }
        if (r.config != null) {
            ArrayNode options = Json.array();
            if (r.config.modelId != null) {
                options.add(object("optionId", "model", "value", r.config.modelId));
                if (r.mode.equals("single")) {
                    p.put("model", r.config.modelId);
                }
            }
            if (r.config.permissionPreset != null) {
                options.add(
                        object(
                                "optionId",
                                "runtime.permissionPreset",
                                "value",
                                r.config.permissionPreset));
            }
            if (r.config.thinkingLevel != null)
                options.add(
                        object(
                                "optionId",
                                "runtime.thinkingLevel",
                                "value",
                                r.config.thinkingLevel));
            if (!options.isEmpty()) {
                p.set("config", options);
            }
        }
        JsonNode result = service.call(ctx, r.runtimeId, "gateway.newSession", p);
        if (!text(result.path("conversation"), "id").equals(id)) {
            throw new BusinessException("PROTOCOL_ERROR", "unknown");
        }
        return Json.convert(
                OperationService.created(result, r.runtimeId, id, Json.tree(r)),
                CreatedConversation.class);
    }

        public CompletionStage<Page<Conversation>> listConversations(ConversationQuery request, CallContext ctx) { try { ConversationQuery query=freeze(request);ListOptions paging=new ListOptions();paging.limit=query.limit;paging.cursor=query.cursor;query.limit=ListPagination.limit(paging); return readListConversations(query, ctx).thenApply(v -> { v.data.projection=v.projection; return v.data; }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<Snapshot<Page<Conversation>>> readListConversations(ConversationQuery request, CallContext ctx) {
        return invoke(request, ctx, this::conversations);
    }

    private Snapshot<Page<Conversation>> conversations(CallContext ctx, ConversationQuery r) {
        if (!empty(r.archive) && !Arrays.asList("active", "archived", "all").contains(r.archive)) {
            throw invalid();
        }
        if (!empty(r.pin) && !Arrays.asList("all", "pinned", "unpinned").contains(r.pin)
                || !empty(r.order) && !Arrays.asList("activity", "pinned").contains(r.order)) {
            throw invalid();
        }
        List<Projector.View> views =
                empty(r.runtimeId)
                        ? service.accountViews(ctx)
                        : Collections.singletonList(service.view(ctx, r.runtimeId));
        List<Conversation> values = new ArrayList<>();
        StringBuilder version = new StringBuilder();
        Projection projection = BusinessService.projection("stale", "partial", "account", "0");
        for (Projector.View view : views) {
            projection = view.projection;
            version.append(projection.generation)
                    .append(':')
                    .append(projection.viewVersion)
                    .append(';');
            for (Conversation c : view.conversations) {
                if (!empty(r.agentId) && !r.agentId.equals(c.agentId)
                                && view.members.getOrDefault(c.conversationId, Collections.emptyList())
                                        .stream().noneMatch(m -> m.actor != null
                                                && "agent".equals(m.actor.kind)
                                                && r.agentId.equals(m.actor.agentId))
                        || !empty(r.pin) && !"all".equals(r.pin)
                                && c.pinned != "pinned".equals(r.pin)
                        || !empty(r.search)
                                && !c.name.toLowerCase(Locale.ROOT)
                                        .contains(r.search.toLowerCase(Locale.ROOT))
                        || !"all".equals(r.archive) && c.archived != "archived".equals(r.archive)) {
                    continue;
                }
                values.add(c);
            }
        }
        values.sort(
                (a, b) -> {
                    int c = Boolean.compare(b.pinned, a.pinned);
                    if (c == 0 && "pinned".equals(r.order)) {
                        String aOrder = a.presentation == null || a.presentation.pinOrder == null
                                ? "18446744073709551615" : a.presentation.pinOrder;
                        String bOrder = b.presentation == null || b.presentation.pinOrder == null
                                ? "18446744073709551615" : b.presentation.pinOrder;
                        c = compare(aOrder, bOrder);
                    }
                    if (c == 0) c = compare(b.lastActivityAt, a.lastActivityAt);
                    if (c == 0) c = a.runtimeId.compareTo(b.runtimeId);
                    return c == 0 ? a.conversationId.compareTo(b.conversationId) : c;
                });
        if (empty(r.runtimeId)) {
            projection.phase = "stale";
            projection.coverage = "partial";
        }
        return BusinessService.snapshot(
                page(
                        ctx,
                        values,
                        "conversations",
                        Values.hash(
                                Json.tree(
                                        Arrays.asList(
                                                r.runtimeId, r.search, r.archive, r.agentId,
                                                r.pin, r.order))),
                        version.toString(),
                        r.cursor,
                        r.limit),
                projection);
    }

    private <T> Page<T> page(
            CallContext ctx,
            List<T> values,
            String kind,
            String scope,
            String version,
            String cursor,
            int limit) {
        return Pagination.page(
                values, service.messaging(ctx).state().scope, kind, scope, version, cursor, limit);
    }

    public CompletionStage<Snapshot<Conversation>> getConversation(ConversationRef request, CallContext ctx) {
        return getConversation(request, null, ctx);
    }
    public CompletionStage<Snapshot<Conversation>> getConversation(ConversationRef request, ReadOptions options, CallContext ctx) {
        String consistency=options==null||options.consistency==null?"cache":options.consistency;
        if (!"cache".equals(consistency)&&!"refresh".equals(consistency)) return failed(invalid());
        return "refresh".equals(consistency)?readConversationFromServer(request,ctx):invoke(request,ctx,this::conversation);
    }

    private Snapshot<Conversation> conversation(CallContext ctx, ConversationRef r) {
        ref(r);
        Projector.View v = service.conversationView(ctx, r);
        for (Conversation c : v.conversations) {
            if (c.conversationId.equals(r.conversationId)) {
                return BusinessService.snapshot(c, v.projection);
            }
        }
        return BusinessService.snapshot(null, v.projection);
    }

    public CompletionStage<Snapshot<EffectiveConfig>> getConversationConfig(
            ConversationRef request, CallContext ctx) {
        return invoke(request, ctx, this::effectiveConfig);
    }

    private Snapshot<EffectiveConfig> effectiveConfig(CallContext ctx, ConversationRef r) {
        ref(r);
        Projector.View v = service.conversationView(ctx, r);
        EffectiveConfig c = v.configs.get(r.conversationId);
        if (c == null) {
            throw error("SYNC_NOT_READY");
        }
        return BusinessService.snapshot(c, v.projection);
    }

    public CompletionStage<ConversationRef> renameConversation(
            RenameRequest request, CallContext ctx) {
        return renameConversation(request, null, ctx);
    }

    public CompletionStage<ConversationRef> renameConversation(
            RenameRequest request, MutationOptions options, CallContext ctx) {
        return mutation(
                request,
                options,
                ctx,
                "conversation.rename",
                "gateway.updateSession",
                ConversationRef.class,
                (c, r) -> {
                    ref(r);
                    if (r.name == null || r.name.trim().isEmpty()) {
                        throw invalid();
                    }
                    service.call(
                            c,
                            r.runtimeId,
                            "gateway.updateSession",
                            object(
                                    "conversationId",
                                    r.conversationId,
                                    "title",
                                    r.name,
                                    "titleSource",
                                    "manual"));
                    return r;
                });
    }

    public CompletionStage<ConversationRef> archiveConversation(
            ConversationRef request, CallContext ctx) {
        return archive(request, null, ctx, true);
    }

    public CompletionStage<ConversationRef> unarchiveConversation(
            ConversationRef request, CallContext ctx) {
        return archive(request, null, ctx, false);
    }

    public CompletionStage<ConversationRef> archiveConversation(
            ConversationRef request, MutationOptions options, CallContext ctx) {
        return archive(request, options, ctx, true);
    }

    public CompletionStage<ConversationRef> unarchiveConversation(
            ConversationRef request, MutationOptions options, CallContext ctx) {
        return archive(request, options, ctx, false);
    }

    private CompletionStage<ConversationRef> archive(
            ConversationRef request, MutationOptions options, CallContext ctx, boolean archive) {
        return mutation(
                request,
                options,
                ctx,
                archive ? "conversation.archive" : "conversation.unarchive",
                "gateway.updateSession",
                ConversationRef.class,
                (c, r) -> {
                    ref(r);
                    service.call(
                            c,
                            r.runtimeId,
                            "gateway.updateSession",
                            object(
                                    "conversationId",
                                    r.conversationId,
                                    "extraPatch",
                                    object("archived", archive)));
                    return r;
                });
    }

    public CompletionStage<ConversationRef> updateConversationConfig(
            ConfigRequest request, CallContext ctx) {
        return updateConversationConfig(request, null, ctx);
    }

    public CompletionStage<ConversationRef> updateConversationConfig(
            ConfigRequest request, MutationOptions options, CallContext ctx) {
        final ConfigRequest frozen;
        try {
            service.requireUser(ctx);
            frozen = freeze(request);
            config(frozen.config);
            if (frozen.config != null && frozen.config.thinkingLevel != null) {
                return failed(error("UNSUPPORTED"));
            }
        } catch (BusinessException failure) {
            return failed(failure);
        }
        return mutation(
                frozen,
                options,
                ctx,
                "conversation.configure",
                "gateway.updateConversationConfig",
                ConversationRef.class,
                (c, r) -> {
                    ref(r);
                    if (empty(r.expectedVersion)
                            || r.config == null
                            || r.config.modelId == null
                                    && r.config.permissionPreset == null
                                    && r.config.thinkingLevel == null) {
                        throw invalid();
                    }
                    config(r.config);
                    ObjectNode p =
                            object(
                                    "conversationId",
                                    r.conversationId,
                                    "expectedVersion",
                                    r.expectedVersion);
                    if (r.config.modelId != null) {
                        p.put("modelId", r.config.modelId);
                    }
                    if (r.config.permissionPreset != null) {
                        p.put("permissionPreset", r.config.permissionPreset);
                    }
                    service.call(c, r.runtimeId, "gateway.updateConversationConfig", p);
                    return r;
                });
    }

    public CompletionStage<ConversationRef> setConversationConfigOption(
            ConfigOptionRequest request, CallContext ctx) {
        return setConversationConfigOption(request, null, ctx);
    }

    public CompletionStage<ConversationRef> setConversationConfigOption(
            ConfigOptionRequest request, MutationOptions options, CallContext ctx) {
        return mutation(
                request,
                options,
                ctx,
                "conversation.setOption",
                "gateway.setConfigOption",
                ConversationRef.class,
                (c, r) -> {
                    ref(r);
                    if (empty(r.value)
                            || !Arrays.asList(
                                            "model",
                                            "runtime.permissionPreset",
                                            "runtime.thinkingLevel")
                                    .contains(r.optionId)) {
                        throw invalid();
                    }
                    if (r.optionId.equals("runtime.permissionPreset")) {
                        ConversationSettings s = new ConversationSettings();
                        s.permissionPreset = r.value;
                        config(s);
                    }
                    service.call(
                            c,
                            r.runtimeId,
                            "gateway.setConfigOption",
                            object(
                                    "conversationId",
                                    r.conversationId,
                                    "optionId",
                                    r.optionId,
                                    "value",
                                    r.value));
                    return r;
                });
    }

        public CompletionStage<Page<Member>> listMembers(MemberQuery request, CallContext ctx) { return listMembers(request, null, ctx); }
    public CompletionStage<Page<Member>> listMembers(MemberQuery request, ListOptions options, CallContext ctx) { try { final ListOptions frozenOptions=ListPagination.copy(options); final MemberQuery frozenRequest=request==null?null:freeze(request); return readListMembers(frozenRequest, ctx).thenApply(v -> { return lists.snapshot("listMembers", frozenRequest, frozenOptions,v); }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<Snapshot<List<Member>>> readListMembers(MemberQuery request, CallContext ctx) {
        return invoke(request, ctx, this::members);
    }

    private Snapshot<List<Member>> members(CallContext ctx, MemberQuery r) {
        ref(r);
        Projector.View v = service.conversationView(ctx, r);
        List<Member> out = new ArrayList<>();
        for (Member m : v.members.getOrDefault(r.conversationId, Collections.emptyList())) {
            if (r.includeRemoved || !m.status.equals("removed")) {
                out.add(m);
            }
        }
        return BusinessService.snapshot(out, v.projection);
    }

    public CompletionStage<MemberResult> addMember(MemberRequest request, CallContext ctx) {
        return addMember(request, null, ctx);
    }

    public CompletionStage<MemberResult> addMember(
            MemberRequest request, MutationOptions options, CallContext ctx) {
        return mutation(
                request,
                options,
                ctx,
                "member.add",
                "gateway.addConversationMember",
                MemberResult.class,
                (c, r) -> member(c, r, "add"));
    }

    public CompletionStage<MemberResult> updateMember(MemberRequest request, CallContext ctx) {
        return updateMember(request, null, ctx);
    }

    public CompletionStage<MemberResult> updateMember(
            MemberRequest request, MutationOptions options, CallContext ctx) {
        return mutation(
                request,
                options,
                ctx,
                "member.update",
                "gateway.updateConversationMember",
                MemberResult.class,
                (c, r) -> member(c, r, "update"));
    }

    public CompletionStage<MemberResult> removeMember(MemberRequest request, CallContext ctx) {
        return removeMember(request, null, ctx);
    }

    public CompletionStage<MemberResult> removeMember(
            MemberRequest request, MutationOptions options, CallContext ctx) {
        return mutation(
                request,
                options,
                ctx,
                "member.remove",
                "gateway.removeConversationMember",
                MemberResult.class,
                (c, r) -> member(c, r, "remove"));
    }

    private MemberResult member(CallContext ctx, MemberRequest r, String action) {
        ref(r);
        memberAdmission(ctx, r, action);
        ObjectNode p = object("conversationId", r.conversationId);
        String id = r.memberId;
        if (action.equals("add")) {
            if (empty(r.agentId)) {
                throw invalid();
            }
            id = UUID.randomUUID().toString();
            p.put("agentId", r.agentId);
        } else {
            if (empty(id)
                    || empty(r.expectedVersion)
                    || action.equals("update")
                            && r.displayName == null
                            && r.modelId == null
                            && r.responsibility == null) {
                throw invalid();
            }
            p.put("expectedVersion", r.expectedVersion);
        }
        p.put("memberId", id);
        if (r.displayName != null) {
            p.put("identityName", r.displayName);
        }
        if (r.modelId != null) {
            p.put("model", r.modelId);
        }
        if (r.responsibility != null)
            p.set("agentCard", object("description", responsibility(r.responsibility)));
        String method =
                action.equals("add")
                        ? "gateway.addConversationMember"
                        : action.equals("update")
                                ? "gateway.updateConversationMember"
                                : "gateway.removeConversationMember";
        JsonNode result = service.call(ctx, r.runtimeId, method, p);
        if (!text(result, "id").equals(id)) {
            throw new BusinessException("PROTOCOL_ERROR", "unknown");
        }
        MemberResult out = new MemberResult();
        out.runtimeId = r.runtimeId;
        out.conversationId = r.conversationId;
        out.memberId = id;
        return out;
    }

    private void memberAdmission(CallContext ctx, MemberRequest request, String action) {
        service.catalog(ctx, request.runtimeId);
        Projector.View view = service.conversationView(ctx, request);
        Member selected = null;
        for (Member member :
                view.members.getOrDefault(request.conversationId, Collections.emptyList()))
            if (member.memberId.equals(request.memberId)) selected = member;
        if (action.equals("add")) {
            for (MemberCandidate candidate :
                    service.presentations.memberCandidates(ctx, request, view))
                if (candidate.agentId.equals(request.agentId) && !candidate.add.supported) {
                    if (Arrays.asList("COORDINATOR_ALREADY_PRESENT", "IDENTITY_ALREADY_PRESENT")
                            .contains(candidate.add.reasonCode)) throw error("CONFLICT");
                    throw error("UNSUPPORTED");
                }
        } else if (selected != null && selected.capabilities != null) {
            if (action.equals("remove") && !selected.capabilities.remove.supported
                    || action.equals("update")
                            && (request.displayName != null
                                            && !selected.capabilities.editName.supported
                                    || request.modelId != null
                                            && !selected.capabilities.editModel.supported
                                    || request.responsibility != null
                                            && !selected.capabilities.editResponsibility.supported))
                throw error("UNSUPPORTED");
        }
        if (request.responsibility != null && (selected == null && !action.equals("add")))
            throw error("SYNC_NOT_READY");
    }

    public CompletionStage<MessageAccepted> sendMessage(SendRequest request, CallContext ctx) {
        return sendMessage(request, null, ctx);
    }

    public CompletionStage<MessageAccepted> sendMessage(
            SendRequest request, MutationOptions options, CallContext ctx) {
        MutationOptions opts = options;
        if (request != null && !empty(request.clientCommandId)) {
            opts = new MutationOptions();
            opts.mutationId = request.clientCommandId;
            if (options != null
                    && !empty(options.mutationId)
                    && !options.mutationId.equals(request.clientCommandId))
                return failed(invalid());
        }
        return mutation(
                request,
                opts,
                ctx,
                "message.send",
                "gateway.sendMessage",
                MessageAccepted.class,
                this::send);
    }

    MessageAccepted send(CallContext ctx, SendRequest r) {
        ref(r);
        if (r.text == null
                || r.attachmentIds == null
                || r.text.trim().isEmpty()
                        && r.attachmentIds.isEmpty()
                        && (r.inputParts == null || r.inputParts.isEmpty())) {
            throw invalid();
        }
        String id = empty(r.clientCommandId) ? UUID.randomUUID().toString() : r.clientCommandId;
        if (!id.matches("[A-Za-z0-9][A-Za-z0-9._:-]{0,127}")) throw invalid();
        String prompt = structuredInput(ctx, r);
        ObjectNode p =
                object(
                        "conversationId",
                        r.conversationId,
                        "prompt",
                        prompt,
                        "idempotencyKey",
                        id,
                        "clientUserMessageId",
                        id);
        if (!empty(r.targetMemberId)) {
            p.set("agentTarget", object("schemaVersion", 1, "memberId", r.targetMemberId));
        }
        if (!r.attachmentIds.isEmpty()) {
            // Attachment text and prompt must share the same validated member encoding.
            SendRequest prepared = new SendRequest();
            prepared.runtimeId = r.runtimeId;
            prepared.conversationId = r.conversationId;
            prepared.text = prompt;
            prepared.attachmentIds = r.attachmentIds;
            p.setAll(service.attachments.prepare(ctx, prepared));
        }
        JsonNode result = service.call(ctx, r.runtimeId, "gateway.sendMessage", p);
        String turn = text(result, "turnId"),
                message =
                        fallback(
                                text(result.path("conversationMessage"), "id"),
                                text(result, "messageId"));
        if (turn.isEmpty() || message.isEmpty() || text(result, "messageId").isEmpty()) {
            throw new BusinessException("PROTOCOL_ERROR", "unknown");
        }
        MessageAccepted accepted = new MessageAccepted();
        accepted.runtimeId = r.runtimeId;
        accepted.conversationId = r.conversationId;
        accepted.clientMessageId = id;
        accepted.messageId = message;
        accepted.turnId = turn;
        try {
            service.database.put(
                    service.messaging(ctx).state().scope,
                    "businessAccepted/" + id,
                    Json.tree(accepted));
        } catch (BusinessException e) {
            throw new BusinessException("STORAGE_UNAVAILABLE", "unknown");
        }
        service.attachments.accepted(r);
        return accepted;
    }

    private static String responsibility(ResponsibilityPatch patch) {
        if (patch == null
                || !Arrays.asList("inherit", "override").contains(patch.mode)
                || patch.mode.equals("override")
                        && (patch.text == null || patch.text.trim().isEmpty())) throw invalid();
        return patch.mode.equals("inherit") ? "" : patch.text;
    }

    private static String escape(String s) {
        return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;");
    }

    private String structuredInput(CallContext ctx, SendRequest r) {
        if (r.inputParts == null || r.mentions == null) throw invalid();
        List<String> mentions = new ArrayList<>(), attachments = new ArrayList<>();
        StringBuilder prompt = new StringBuilder();
        if (!r.inputParts.isEmpty())
            for (InputPart part : r.inputParts) {
                if (part == null) throw invalid();
                switch (part.kind) {
                    case "text":
                        if (part.text == null) throw invalid();
                        prompt.append(escape(part.text));
                        break;
                    case "memberMention":
                        mentions.add(part.memberId);
                        prompt.append("<member-mention member-id=\"")
                                .append(part.memberId)
                                .append("\"/>");
                        break;
                    case "attachment":
                        NodeQueries.required(part.attachmentId);
                        attachments.add(part.attachmentId);
                        break;
                    default:
                        throw invalid();
                }
            }
        else {
            for (MemberMention mention : r.mentions) {
                if (mention == null) throw invalid();
                mentions.add(mention.memberId);
            }
            for (String id : new LinkedHashSet<>(mentions))
                prompt.append("<member-mention member-id=\"").append(id).append("\"/>");
            if (!mentions.isEmpty()) prompt.append(' ');
            prompt.append(mentions.isEmpty() ? r.text : escape(r.text));
        }
        if (!r.inputParts.isEmpty()) {
            if (!r.attachmentIds.isEmpty() && !r.attachmentIds.equals(attachments)) throw invalid();
            r.attachmentIds = attachments;
        }
        if (!mentions.isEmpty()) {
            Projector.View view = service.conversationView(ctx, r);
            Conversation selected = null;
            for (Conversation conv : view.conversations)
                if (conv.conversationId.equals(r.conversationId)) selected = conv;
            if (selected == null) throw error("SYNC_NOT_READY");
            if (!selected.mode.equals("group") || !empty(r.targetMemberId)) throw invalid();
            for (String id : mentions) {
                if (id == null || !id.matches("[A-Za-z0-9][A-Za-z0-9._:-]{0,127}")) throw invalid();
                boolean active = false;
                for (Member member :
                        view.members.getOrDefault(r.conversationId, Collections.emptyList()))
                    active |= member.memberId.equals(id) && member.status.equals("active");
                if (!active) throw error("CONFLICT");
            }
        }
        return prompt.toString();
    }

        public CompletionStage<Page<Message>> listMessages(MessageQuery request, CallContext ctx) { try { MessageQuery query=freeze(request);ListOptions paging=new ListOptions();paging.limit=query.limit;paging.cursor=query.cursor;query.limit=ListPagination.limit(paging); return readListMessages(query, ctx).thenApply(v -> { v.data.projection=v.projection; return v.data; }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<Snapshot<Page<Message>>> readListMessages(MessageQuery request, CallContext ctx) {
        return invoke(request, ctx, this::messages);
    }

    private Snapshot<Page<Message>> messages(CallContext ctx, MessageQuery r) {
        ref(r);
        Projector.View v = service.conversationView(ctx, r);
        List<Message> out = new ArrayList<>();
        for (Message m : v.messages) {
            if (m.conversationId.equals(r.conversationId)) {
                out.add(m);
            }
        }
        return BusinessService.snapshot(
                page(
                        ctx,
                        out,
                        "messages",
                        r.runtimeId + "/" + r.conversationId,
                        v.projection.generation + v.projection.viewVersion,
                        r.cursor,
                        r.limit),
                v.projection);
    }

    public CompletionStage<Snapshot<MessageDetail>> getMessageDetail(
            MessageDetailQuery request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    ref(r);
                    if (empty(r.messageId)) {
                        throw invalid();
                    }
                    Projector.View v = service.conversationView(c, r);
                    for (Message m : v.messages) {
                        if (m.conversationId.equals(r.conversationId)
                                && m.messageId.equals(r.messageId)) {
                            List<Item> items =
                                    new ArrayList<>(
                                            v.items.getOrDefault(
                                                    m.messageId, Collections.emptyList()));
                            items.sort((a, b) -> compare(a.position, b.position));
                            Page<Item> page =
                                    page(
                                            c,
                                            items,
                                            "items",
                                            r.runtimeId
                                                    + "/"
                                                    + r.conversationId
                                                    + "/"
                                                    + r.messageId,
                                            v.projection.generation + v.projection.viewVersion,
                                            r.itemCursor,
                                            r.limit);
                            MessageDetail detail = new MessageDetail();
                            detail.message = m;
                            detail.items = page.items;
                            detail.complete =
                                    !service.config.isScopedReadiness()
                                            && v.projection.coverage.equals("complete");
                            detail.nextItemCursor = page.nextCursor;
                            return BusinessService.snapshot(detail, v.projection);
                        }
                    }
                    return BusinessService.snapshot(null, v.projection);
                });
    }

    public CompletionStage<Snapshot<Turn>> getTurn(TurnRef request, CallContext ctx) {
        return invoke(request, ctx, this::turn);
    }

    private Snapshot<Turn> turn(CallContext ctx, TurnRef r) {
        ref(r);
        if (empty(r.turnId)) {
            throw invalid();
        }
        Projector.View v = service.conversationView(ctx, r);
        for (Turn t : v.turns) {
            if (t.conversationId.equals(r.conversationId) && t.turnId.equals(r.turnId)) {
                return BusinessService.snapshot(t, v.projection);
            }
        }
        return BusinessService.snapshot(null, v.projection);
    }

    public CompletionStage<StateResult> cancelTurn(TurnRef request, CallContext ctx) {
        return invoke(request, ctx, this::cancel);
    }

    StateResult cancel(CallContext ctx, TurnRef r) {
        ref(r);
        if (empty(r.turnId)) {
            throw invalid();
        }
        JsonNode result =
                service.call(
                        ctx,
                        r.runtimeId,
                        "gateway.cancelConversationTurn",
                        object("conversationId", r.conversationId, "turnId", r.turnId));
        StateResult state = new StateResult();
        state.state = result.path("cancelled").asBoolean() ? "cancelled" : "requested";
        return state;
    }

        public CompletionStage<Page<ExecutionActivity>> listExecutionActivity(ConversationRef request, CallContext ctx) { return listExecutionActivity(request, null, ctx); }
    public CompletionStage<Page<ExecutionActivity>> listExecutionActivity(ConversationRef request, ListOptions options, CallContext ctx) { try { final ListOptions frozenOptions=ListPagination.copy(options); final ConversationRef frozenRequest=request==null?null:freeze(request); return readListExecutionActivity(frozenRequest, ctx).thenApply(v -> { return lists.snapshot("listExecutionActivity", frozenRequest, frozenOptions,v); }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<Snapshot<List<ExecutionActivity>>> readListExecutionActivity(ConversationRef request, CallContext ctx) {
        return invoke(request, ctx, this::activity);
    }

    private Snapshot<List<ExecutionActivity>> activity(CallContext ctx, ConversationRef r) {
        ref(r);
        Projector.View v = service.conversationView(ctx, r);
        List<ExecutionActivity> out = new ArrayList<>();
        for (ExecutionActivity a : v.activities) {
            if (a.conversationId.equals(r.conversationId)) {
                out.add(a);
            }
        }
        return BusinessService.snapshot(out, v.projection);
    }

    public Subscription subscribeConversations(
            ConversationQuery request,
            com.aliyun.wuying.sdk.model.SubscriptionListener<Page<Conversation>> observer,
            CallContext ctx) {
        ConversationQuery r = freeze(request);
        return service.observe(ctx, c -> conversations(c, r), observer);
    }

    public Subscription subscribeConversation(
            ConversationRef request,
            com.aliyun.wuying.sdk.model.SubscriptionListener<Conversation> observer,
            CallContext ctx) {
        ConversationRef r = freeze(request);
        return service.observe(ctx, c -> conversation(c, r), observer);
    }

    public Subscription subscribeConversationConfig(
            ConversationRef request,
            com.aliyun.wuying.sdk.model.SubscriptionListener<EffectiveConfig> observer,
            CallContext ctx) {
        ConversationRef r = freeze(request);
        return service.observe(ctx, c -> effectiveConfig(c, r), observer);
    }

    public Subscription subscribeMembers(
            MemberQuery request,
            com.aliyun.wuying.sdk.model.SubscriptionListener<List<Member>> observer,
            CallContext ctx) {
        MemberQuery r = freeze(request);
        return service.observe(ctx, c -> members(c, r), observer);
    }

    public Subscription subscribeMessages(
            MessageQuery request,
            com.aliyun.wuying.sdk.model.SubscriptionListener<Page<Message>> observer,
            CallContext ctx) {
        MessageQuery r = freeze(request);
        return service.observe(ctx, c -> messages(c, r), observer);
    }

    public Subscription subscribeTurn(
            TurnRef request, com.aliyun.wuying.sdk.model.SubscriptionListener<Turn> observer, CallContext ctx) {
        TurnRef r = freeze(request);
        return service.observe(ctx, c -> turn(c, r), observer);
    }

    public Subscription subscribeExecutionActivity(
            ConversationRef request,
            com.aliyun.wuying.sdk.model.SubscriptionListener<List<ExecutionActivity>> observer,
            CallContext ctx) {
        ConversationRef r = freeze(request);
        return service.observe(ctx, c -> activity(c, r), observer);
    }

        private CompletionStage<Page<GroupSyncState>> listGroupSyncStates(RuntimeRef request, CallContext ctx) { return listGroupSyncStates(request, null, ctx); }
    private CompletionStage<Page<GroupSyncState>> listGroupSyncStates(RuntimeRef request, ListOptions options, CallContext ctx) { try { final ListOptions frozenOptions=ListPagination.copy(options); final RuntimeRef frozenRequest=request==null?null:freeze(request); return readListGroupSyncStates(frozenRequest, ctx).thenApply(v -> { return lists.page("listGroupSyncStates", frozenRequest, frozenOptions,v); }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<List<GroupSyncState>> readListGroupSyncStates(RuntimeRef request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    if (empty(r.runtimeId)) throw invalid();
                    if (service.config.isWaitForAllGroups()) throw error("UNSUPPORTED");
                    String controller = service.controller(c, r.runtimeId);
                    List<GroupSyncState> result = new ArrayList<>();
                    for (GroupSyncState state : service.messaging(c).groupStates())
                        if (controller.isEmpty() || state.controllerUserId.equals(controller))
                            result.add(state);
                    return result;
                });
    }

    private CompletionStage<GroupSyncState> syncConversation(
            ConversationRef request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    ref(r);
                    if (service.config.isWaitForAllGroups()) throw error("UNSUPPORTED");
                    String controller = service.runtime(c, r.runtimeId).machine;
                    JsonNode group =
                            service.messaging(c)
                                    .resolveConversation(c, r.conversationId, controller);
                    return service.messaging(c).sync(c, text(group, "groupId"));
                });
    }

    public MessageStream sendMessageStream(SendRequest request, CallContext ctx) {
        service.requireUser(ctx);
        return new BusinessMessageStream(this, service, freeze(request), ctx);
    }

    public CompletionStage<MessageCompletion> sendMessageAndWait(
            SendRequest request, CallContext ctx) {
        MessageStream stream = sendMessageStream(request, ctx);
        java.util.concurrent.CompletableFuture<MessageCompletion> result =
                new java.util.concurrent.CompletableFuture<>();
        final class Drain implements Runnable {
            public void run() {
                stream.next(ctx)
                        .whenComplete(
                                (chunk, error) -> {
                                    if (error != null) {
                                        result.completeExceptionally(error);
                                        return;
                                    }
                                    if (!chunk.isPresent()) {
                                        stream.accepted()
                                                .thenCombine(
                                                        stream.result(),
                                                        (a, t) -> {
                                                            MessageCompletion c =
                                                                    new MessageCompletion();
                                                            c.accepted = a;
                                                            c.turn = t;
                                                            return c;
                                                        })
                                                .whenComplete(
                                                        (v, e) -> {
                                                            if (e != null) {
                                                                result.completeExceptionally(e);
                                                            } else {
                                                                result.complete(v);
                                                            }
                                                        });
                                    } else {
                                        try {
                                            service.timer.execute(this);
                                        } catch (
                                                java.util.concurrent.RejectedExecutionException e) {
                                            result.completeExceptionally(
                                                    com.aliyun.wuying.sdk.internal.business.Values
                                                            .error("CLIENT_CLOSED"));
                                        }
                                    }
                                });
            }
        }
        result.whenComplete((v, e) -> stream.close());
        new Drain().run();
        return result;
    }

        public CompletionStage<Page<Interaction>> listInteractions(InteractionQuery request, CallContext ctx) { return listInteractions(request, null, ctx); }
    public CompletionStage<Page<Interaction>> listInteractions(InteractionQuery request, ListOptions options, CallContext ctx) { try { final ListOptions frozenOptions=ListPagination.copy(options); final InteractionQuery frozenRequest=request==null?null:freeze(request); return readListInteractions(frozenRequest, ctx).thenApply(v -> { return lists.snapshot("listInteractions", frozenRequest, frozenOptions,v); }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<Snapshot<List<Interaction>>> readListInteractions(InteractionQuery request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    ref(r);
                    return service.interactions.list(c, r);
                });
    }

    public Subscription subscribeInteractions(
            InteractionQuery request,
            com.aliyun.wuying.sdk.model.SubscriptionListener<List<Interaction>> observer,
            CallContext ctx) {
        InteractionQuery r = freeze(request);
        ref(r);
        return service.observe(ctx, c -> service.interactions.list(c, r), observer);
    }

    public CompletionStage<InteractionResponse> respondPermission(
            PermissionRequest request, CallContext ctx) {
        return mutation(
                request,
                null,
                ctx,
                "interaction.permission",
                "gateway.respondPermission",
                InteractionResponse.class,
                (c, r) -> {
                    ref(r);
                    if (empty(r.interactionId) || empty(r.expectedVersion) || empty(r.optionId)) {
                        throw invalid();
                    }
                    return service.interactions.respond(
                            c,
                            r,
                            r.interactionId,
                            r.expectedVersion,
                            "permission",
                            r.optionId,
                            null);
                });
    }

    public CompletionStage<InteractionResponse> respondQuestion(
            QuestionRequest request, CallContext ctx) {
        return respondQuestion(request, null, ctx);
    }

    public CompletionStage<InteractionResponse> respondQuestion(
            QuestionRequest request, MutationOptions options, CallContext ctx) {
        return mutation(
                request,
                options,
                ctx,
                "interaction.question",
                "gateway.respondInteraction",
                InteractionResponse.class,
                (c, r) -> {
                    ref(r);
                    if (empty(r.interactionId) || empty(r.expectedVersion)) {
                        throw invalid();
                    }
                    return service.interactions.respond(
                            c, r, r.interactionId, r.expectedVersion, "question", "", r);
                });
    }

    private Subscription subscribeGroupSyncStates(
            RuntimeRef request,
            java.util.function.Consumer<GroupSyncState> handler,
            CallContext ctx) {
        RuntimeRef r = freeze(request);
        if (empty(r.runtimeId) || handler == null) {
            throw invalid();
        }
        if (service.config.isWaitForAllGroups()) {
            throw error("UNSUPPORTED");
        }
        final Map<String, String> versions = new HashMap<>();
        return service.observe(
                ctx,
                c -> {
                    BusinessService.Target target = service.runtime(c, r.runtimeId);
                    List<GroupSyncState> values = new ArrayList<>();
                    for (GroupSyncState value : service.messaging(c).groupStates()) {
                        if (value.controllerUserId.equals(target.machine)) {
                            values.add(value);
                        }
                    }
                    return BusinessService.snapshot(
                            values,
                            BusinessService.projection(
                                    "ready", "partial", target.installation, "0"));
                },
                new com.aliyun.wuying.sdk.model.SubscriptionListener<List<GroupSyncState>>() {
                    public void onSnapshot(Snapshot<List<GroupSyncState>> snapshot) {
                        for (GroupSyncState state : snapshot.data) {
                            String hash = Values.hash(Json.tree(state));
                            if (!hash.equals(versions.put(state.groupId, hash))) {
                                handler.accept(state);
                            }
                        }
                    }

                    public void onError(BusinessException error) {}
                });
    }

    private CompletionStage<Snapshot<Conversation>> readConversationFromServer(
            ConversationRef request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    ref(r);
                    return service.remote(
                            c,
                            r.runtimeId,
                            "conversationSummary",
                            object("conversationId", r.conversationId),
                            Conversation.class);
                });
    }

        public CompletionStage<Page<SidebarGroup>> listConversationGroups(ConversationGroupQuery request, CallContext ctx) { try { ConversationGroupQuery query=freeze(request);ListOptions paging=new ListOptions();paging.limit=query.limit;paging.cursor=query.cursor;query.limit=ListPagination.limit(paging); return readListConversationGroups(query, ctx).thenApply(v -> { v.data.projection=v.projection; return v.data; }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<Snapshot<Page<SidebarGroup>>> readListConversationGroups(ConversationGroupQuery request, CallContext ctx) {
        return invoke(request, ctx, (c, r) -> service.sidebar.groups(c, r));
    }

    public Subscription subscribeConversationGroups(
            ConversationGroupQuery request,
            com.aliyun.wuying.sdk.model.SubscriptionListener<Page<SidebarGroup>> observer,
            CallContext ctx) {
        ConversationGroupQuery r = freeze(request);
        return service.observe(ctx, c -> service.sidebar.groups(c, r), observer);
    }

        public CompletionStage<Page<Conversation>> listSidebarConversations(SidebarRowsQuery request, CallContext ctx) { try { SidebarRowsQuery query=freeze(request);ListOptions paging=new ListOptions();paging.limit=query.limit;paging.cursor=query.cursor;query.limit=ListPagination.limit(paging); return readListSidebarConversations(query, ctx).thenApply(v -> { v.data.projection=v.projection; return v.data; }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<Snapshot<Page<Conversation>>> readListSidebarConversations(SidebarRowsQuery request, CallContext ctx) {
        return invoke(request, ctx, (c, r) -> service.sidebar.rows(c, r));
    }

    public Subscription subscribeSidebarConversations(
            SidebarRowsQuery request,
            com.aliyun.wuying.sdk.model.SubscriptionListener<Page<Conversation>> observer,
            CallContext ctx) {
        SidebarRowsQuery r = freeze(request);
        return service.observe(ctx, c -> service.sidebar.rows(c, r), observer);
    }

    public CompletionStage<ConversationRef> setConversationPinned(
            PinnedRequest request, CallContext ctx) {
        return setConversationPinned(request, null, ctx);
    }

    public CompletionStage<ConversationRef> setConversationPinned(
            PinnedRequest request, MutationOptions options, CallContext ctx) {
        return mutation(
                request,
                options,
                ctx,
                "conversation.pin",
                "gateway.updateSession",
                ConversationRef.class,
                (c, r) -> {
                    ref(r);
                    Snapshot<Conversation> selected = conversation(c, r);
                    if (selected.data == null) throw error("SYNC_NOT_READY");
                    if (selected.data.header != null && !selected.data.header.actions.pin.supported)
                        throw error("UNSUPPORTED");
                    service.call(
                            c,
                            r.runtimeId,
                            "gateway.updateSession",
                            object("conversationId", r.conversationId, "pinned", r.pinned));
                    return r;
                });
    }

    public CompletionStage<ConversationAttachmentTarget> prepareConversationAttachmentTarget(
            ConversationRef request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    ref(r);
                    service.queries.advertised(
                            c, r.runtimeId, "gateway.prepareConversationAttachmentTarget");
                    JsonNode raw =
                            service.call(
                                    c,
                                    r.runtimeId,
                                    "gateway.prepareConversationAttachmentTarget",
                                    object("conversationId", r.conversationId));
                    com.fasterxml.jackson.databind.node.ObjectNode out =
                            (com.fasterxml.jackson.databind.node.ObjectNode)
                                    NodeQueries.storage(raw, r.runtimeId, r.conversationId);
                    if (!out.path("state").asText().equals("ready")
                            || text(raw, "storageConversationId").isEmpty()
                            || text(raw, "groupPlatform").isEmpty()) throw error("PROTOCOL_ERROR");
                    out.set("storageConversationId", raw.get("storageConversationId"));
                    out.set("groupPlatform", raw.get("groupPlatform"));
                    return Json.convert(out, ConversationAttachmentTarget.class);
                });
    }

    public CompletionStage<Snapshot<MessageFilesResult>> getMessageFiles(
            MessageFilesQuery request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    ref(r);
                    JsonNode rows = Json.tree(r).path("messages");
                    if (!rows.isArray() || rows.size() == 0 || rows.size() > 20) throw invalid();
                    Set<String> seen = new HashSet<>();
                    for (JsonNode row : rows) {
                        String id = text(row, "messageId");
                        if (id.isEmpty()
                                || id.length() > 256
                                || !seen.add(id)
                                || row.hasNonNull("cursor")
                                        && (text(row, "cursor").isEmpty()
                                                || text(row, "cursor").length() > 128))
                            throw invalid();
                    }
                    return service.remote(
                            c,
                            r.runtimeId,
                            "messageFiles",
                            object(
                                    "schemaVersion",
                                    1,
                                    "conversationId",
                                    r.conversationId,
                                    "messages",
                                    rows),
                            MessageFilesResult.class);
                });
    }

    public CompletionStage<Snapshot<MessagePresentation>> getMessagePresentation(
            PresentationQuery request, CallContext ctx) {
        return invoke(request, ctx, this::presentation);
    }

    private Snapshot<MessagePresentation> presentation(CallContext c, PresentationQuery r) {
        ref(r);
        if (empty(r.messageId)
                || !empty(r.consistency)
                        && !Arrays.asList("cache", "refresh").contains(r.consistency))
            throw invalid();
        Projector.View view = service.conversationView(c, r);
        JsonNode value =
                "refresh".equals(r.consistency)
                        ? service.queries.read(
                                c,
                                r.runtimeId,
                                "presentation",
                                object(
                                        "conversationId",
                                        r.conversationId,
                                        "messageId",
                                        r.messageId))
                        : service.presentations.cached(view, r);
        if (value == null) return BusinessService.snapshot(null, view.projection);
        MessagePresentation model = Json.convert(value, MessagePresentation.class);
        Page<PresentationItem> page =
                ConversationManagerPaging.page(
                        c,
                        model.process.items,
                        r,
                        model.snapshotRevision,
                        object(
                                "scope",
                                service.messaging(c).state().scope,
                                "kind",
                                "presentation",
                                "runtimeId",
                                r.runtimeId,
                                "conversationId",
                                r.conversationId,
                                "messageId",
                                r.messageId));
        model.process.items = page.items;
        model.process.nextCursor = page.nextCursor;
        return BusinessService.snapshot(model, view.projection);
    }

        public CompletionStage<ActiveExecutionPage> listActiveExecutions(ConversationRef request, CallContext ctx) { return listActiveExecutions(request, null, ctx); }
    public CompletionStage<ActiveExecutionPage> listActiveExecutions(ConversationRef request, ListOptions options, CallContext ctx) { try { final ListOptions frozenOptions=ListPagination.copy(options); final ConversationRef frozenRequest=request==null?null:freeze(request); return readListActiveExecutions(frozenRequest, ctx).thenApply(v -> { ActiveExecutionPage result=ListPagination.metadata(lists.page("listActiveExecutions", frozenRequest, frozenOptions,v.data.executions),new ActiveExecutionPage());result.projection=v.projection;result.complete=v.data.complete;return result; }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<Snapshot<ActiveExecutionSnapshot>> readListActiveExecutions(ConversationRef request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    ref(r);
                    return service.remote(
                            c,
                            r.runtimeId,
                            "executions",
                            object("conversationId", r.conversationId),
                            ActiveExecutionSnapshot.class);
                });
    }

    public Subscription subscribeActiveExecutions(
            ConversationRef request,
            com.aliyun.wuying.sdk.model.SubscriptionListener<ActiveExecutionSnapshot> observer,
            CallContext ctx) {
        ConversationRef r = freeze(request);
        ref(r);
        return service.observe(
                ctx,
                c ->
                        service.remote(
                                c,
                                r.runtimeId,
                                "executions",
                                object("conversationId", r.conversationId),
                                ActiveExecutionSnapshot.class),
                observer);
    }

    public CompletionStage<StateResult> cancelExecution(
            CancelExecutionRequest request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    ref(r);
                    if (empty(r.executionId) || empty(r.expectedVersion)) throw invalid();
                    JsonNode current =
                            service.queries.read(
                                    c,
                                    r.runtimeId,
                                    "executions",
                                    object("conversationId", r.conversationId));
                    JsonNode found = null;
                    for (JsonNode execution : current.path("executions"))
                        if (text(execution, "executionId").equals(r.executionId)) found = execution;
                    if (found == null
                            || !found.path("cancel").path("supported").asBoolean()
                            || !text(found, "revision").equals(r.expectedVersion))
                        throw error("CONFLICT");
                    JsonNode result =
                            service.call(
                                    c,
                                    r.runtimeId,
                                    "gateway.cancelConversationTurn",
                                    object(
                                            "conversationId",
                                            found.path("ownerConversationId"),
                                            "turnId",
                                            found.path("turnId")));
                    return Json.convert(
                            object(
                                    "state",
                                    result.path("cancelled").asBoolean()
                                            ? "cancelled"
                                            : "requested"),
                            StateResult.class);
                });
    }

    public CompletionStage<Snapshot<ComposerCapabilities>> getComposerCapabilities(
            ComposerQuery request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    ref(r);
                    return service.remote(
                            c,
                            r.runtimeId,
                            "composer",
                            object("conversationId", r.conversationId, "memberId", r.memberId),
                            ComposerCapabilities.class);
                });
    }

    public CompletionStage<SteerResult> steerTurn(SteerRequest request, CallContext ctx) {
        MutationOptions options = new MutationOptions();
        options.mutationId = request == null ? null : request.clientCommandId;
        return mutation(
                request,
                options,
                ctx,
                "turn.steer",
                "gateway.steerTurn",
                SteerResult.class,
                (c, r) -> {
                    ref(r);
                    if (empty(r.turnId)
                            || empty(r.text)
                            || r.text.trim().isEmpty()
                            || r.clientCommandId == null
                            || !r.clientCommandId.matches("[A-Za-z0-9][A-Za-z0-9._:-]{0,127}"))
                        throw invalid();
                    JsonNode result =
                            service.call(
                                    c,
                                    r.runtimeId,
                                    "gateway.steerTurn",
                                    object(
                                            "conversationId",
                                            r.conversationId,
                                            "turnId",
                                            r.turnId,
                                            "prompt",
                                            r.text,
                                            "messageId",
                                            r.clientCommandId));
                    if (!text(result, "turnId").equals(r.turnId)
                            || text(result, "messageId").isEmpty())
                        throw new BusinessException("PROTOCOL_ERROR", "unknown");
                    return Json.convert(
                            object(
                                    "state",
                                    "accepted",
                                    "runtimeId",
                                    r.runtimeId,
                                    "conversationId",
                                    r.conversationId,
                                    "turnId",
                                    r.turnId,
                                    "messageId",
                                    result.path("messageId")),
                            SteerResult.class);
                });
    }

    public CompletionStage<Snapshot<ConversationHeaderMetadata>> getConversationHeaderMetadata(
            ConversationRef request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    Snapshot<Conversation> s = conversation(c, r);
                    if (s.data == null || s.data.header == null) throw error("SYNC_NOT_READY");
                    return BusinessService.snapshot(s.data.header, s.projection);
                });
    }

        public CompletionStage<Page<MemberCandidate>> listMemberCandidates(ConversationRef request, CallContext ctx) { return listMemberCandidates(request, null, ctx); }
    public CompletionStage<Page<MemberCandidate>> listMemberCandidates(ConversationRef request, ListOptions options, CallContext ctx) { try { final ListOptions frozenOptions=ListPagination.copy(options); final ConversationRef frozenRequest=request==null?null:freeze(request); return readListMemberCandidates(frozenRequest, ctx).thenApply(v -> { return lists.snapshot("listMemberCandidates", frozenRequest, frozenOptions,v); }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<Snapshot<List<MemberCandidate>>> readListMemberCandidates(ConversationRef request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    Snapshot<Conversation> selected = conversation(c, r);
                    if (selected.data == null) throw error("SYNC_NOT_READY");
                    if (!selected.data.mode.equals("group")) throw error("UNSUPPORTED");
                    Projector.View view = service.conversationView(c, r);
                    return BusinessService.snapshot(
                            service.presentations.memberCandidates(c, r, view), view.projection);
                });
    }

    public CompletionStage<Snapshot<MemberSnapshot>> getMemberSnapshot(
            MemberSnapshotQuery request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    ref(r);
                    if (!empty(r.consistency)
                            && !Arrays.asList("cache", "refresh").contains(r.consistency))
                        throw invalid();
                    if ("refresh".equals(r.consistency))
                        return service.remote(
                                c,
                                r.runtimeId,
                                "members",
                                object("conversationId", r.conversationId),
                                MemberSnapshot.class);
                    Projector.View view = service.conversationView(c, r);
                    MemberSnapshot result = new MemberSnapshot();
                    result.members =
                            view.members.getOrDefault(r.conversationId, Collections.emptyList());
                    result.complete =
                            view.projection.phase.equals("ready")
                                    && view.projection.coverage.equals("complete");
                    if (result.complete) result.knownTotal = result.members.size();
                    return BusinessService.snapshot(result, view.projection);
                });
    }

    public CompletionStage<Snapshot<CommandReceipt>> getCommandReceipt(
            CommandReceiptRef request, CallContext ctx) {
        return invoke(request, ctx, (c, r) -> receipt(c, r));
    }

    private Snapshot<CommandReceipt> receipt(CallContext c, CommandReceiptRef r) {
        CommandReceipt result = service.operations.lookup(c, r);
        BusinessService.Target target = service.runtime(c, r.runtimeId);
        Projection projection =
                BusinessService.projection(
                        "ready", "partial", target.installation, hash(Json.tree(result)));
        if (service.config.isScopedReadiness()) {
            projection.controlReady = service.current(target);
            projection.readinessDomain = "agents";
        }
        return BusinessService.snapshot(result, projection);
    }

    public Subscription subscribeCommandReceipt(
            CommandReceiptRef request,
            com.aliyun.wuying.sdk.model.SubscriptionListener<CommandReceipt> observer,
            CallContext ctx) {
        CommandReceiptRef r = freeze(request);
        return service.observeReceipt(
                ctx,
                c -> receipt(c, r),
                observer,
                value -> Arrays.asList("succeeded", "failed").contains(value.state));
    }

    public CompletionStage<Snapshot<CommandReceipt>> getQuestionResponseReceipt(
            QuestionResponseRef request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    ref(r);
                    return BusinessService.snapshot(
                            service.operations.question(c, r),
                            service.conversationView(c, r).projection);
                });
    }

    public CompletionStage<InteractionRefresh> refreshPendingInteractions(
            ConversationRef request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    ref(r);
                    return service.presentations.refreshInteractions(c, r);
                });
    }

    public CompletionStage<ConversationReadBinding> resolveConversationRead(
            ConversationReadQuery request, CallContext ctx) {
        return invoke(request, ctx, (c, r) -> service.history.resolve(c, r));
    }

        public CompletionStage<ConversationHistory> listConversationHistory(ConversationHistoryQuery request, CallContext ctx) { try { ConversationHistoryQuery query=freeze(request);if(query.limit!=null&&(query.limit<1||query.limit>100))throw invalid();ListOptions paging=new ListOptions();paging.limit=query.limit==null?50:query.limit.intValue();paging.cursor=query.cursor;query.limit=(long)ListPagination.limit(paging); return readListConversationHistory(query, ctx).thenApply(v -> { v.data.projection=v.projection; return v.data; }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<Snapshot<ConversationHistory>> readListConversationHistory(ConversationHistoryQuery request, CallContext ctx) {
        return invoke(request, ctx, (c, r) -> service.history.list(c, r));
    }

    public Subscription subscribeConversationHistory(
            ConversationHistoryQuery request,
            com.aliyun.wuying.sdk.model.SubscriptionListener<ConversationHistory> observer,
            CallContext ctx) {
        ConversationHistoryQuery r = freeze(request);
        return service.observe(ctx, c -> service.history.list(c, r), observer);
    }

        private CompletionStage<Page<Group>> listGroups(GroupDirectoryQuery request, CallContext ctx) { try { GroupDirectoryQuery query=freeze(request);ListOptions paging=new ListOptions();paging.limit=query.limit;paging.cursor=query.cursor;query.limit=ListPagination.limit(paging); return readListGroups(query, ctx).thenApply(v -> { Page<Group> result=new Page<>(); result.items=v.groups;result.nextCursor=v.nextCursor==null||v.nextCursor.isEmpty()?null:v.nextCursor;return result; }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<GroupDirectoryPage> readListGroups(GroupDirectoryQuery request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    String controller = service.controller(c, r.runtimeId);
                    com.fasterxml.jackson.databind.node.ObjectNode p =
                            object("limit", r.limit <= 0 ? 50 : r.limit);
                    if (!empty(r.cursor)) p.put("cursor", r.cursor);
                    if (!controller.isEmpty()) p.put("controllerUserId", controller);
                    if (!empty(r.conversationId)) {
                        if (controller.isEmpty()) throw invalid();
                        p.put("conversationId", r.conversationId);
                    }
                    ObjectNode result = (ObjectNode) service.messaging(c).listDirectoryPage(c, p);
                    for (JsonNode group : result.path("groups")) {
                        String runtime =
                                service.runtimeForController(c, text(group, "controllerUserId"));
                        if (runtime != null) ((ObjectNode) group).put("runtimeId", runtime);
                    }
                    return Json.convert(result, GroupDirectoryPage.class);
                });
    }

    private CompletionStage<GroupSyncState> syncGroup(GroupRef request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    if (empty(r.groupId)) throw invalid();
                    String controller = service.runtime(c, r.runtimeId).machine;
                    JsonNode group = service.messaging(c).getDirectoryGroup(c, r.groupId);
                    if (!controller.isEmpty()
                            && !text(group, "controllerUserId").equals(controller))
                        throw error("FORBIDDEN");
                    return service.messaging(c).sync(c, r.groupId);
                });
    }

    public Subscription subscribeLiveProcess(
            ConversationRef request,
            com.aliyun.wuying.sdk.model.SubscriptionListener<LiveProcessSnapshot> observer,
            CallContext ctx) {
        service.requireUser(ctx);
        ConversationRef r = freeze(request);
        ref(r);
        return service.processes.observe(ctx, r, observer);
    }

    /** Administrator extension using the shared Node page contract. */
    CompletionStage<Page<AuthorizedUser>> listAuthorizedUsers(AuthorizedUserQuery request, CallContext ctx) {
        return adminInvoke(request, ctx, (c, r) -> {ListOptions paging=new ListOptions();paging.limit=r.limit;paging.cursor=r.cursor;return page(service.administrator(c).listAuthorizedUsers(c,r.cursor,ListPagination.limit(paging)));});
    }

    CompletionStage<Page<UserGroup>> listAuthorizedGroups(AuthorizedGroupQuery request, CallContext ctx) {
        return adminInvoke(request, ctx, (c, r) -> {ListOptions paging=new ListOptions();paging.limit=r.limit;paging.cursor=r.cursor;return page(service.administrator(c).listGroups(c,r.targetUserId,r.cursor,ListPagination.limit(paging)));});
    }

    CompletionStage<UserGroup> getAuthorizedGroup(AuthorizedGroupRef request, CallContext ctx) {
        return adminInvoke(request, ctx, (c, r) -> service.administrator(c).getGroup(c, r.targetUserId, r.groupId));
    }

    /** Raw durable export retains its authorization snapshot, without fabricating a product projection. */
    CompletionStage<HistoryPage> exportGroupHistory(HistoryQuery request, CallContext ctx) {
        return service.adminCall(ctx, false, (c, im) -> {
            if (request == null) throw invalid();
            return im.exportHistory(c, request);
        });
    }

    /** Keeps the original request and clientMessageId for UNKNOWN outcomes. */
    CompletionStage<PublishReceipt> publishGroupMessage(PublishRequest request, CallContext ctx) {
        return service.adminCall(ctx, true, (c, im) -> {
            if (request == null) throw invalid();
            return im.publishDurable(c, request);
        });
    }

    CompletionStage<GroupSubscription> subscribeGroup(AuthorizedGroupRef request,
            DurableMessageHandler handler, GroupSubscriptionListener listener, CallContext ctx) {
        try {
            AuthorizedGroupRef frozen = freeze(request);
            return service.adminSubscriptions.subscribe(frozen.targetUserId, frozen.groupId, handler, listener, ctx);
        } catch (BusinessException failure) { return failed(failure); }
    }

    CompletionStage<GroupSubscription> subscribeGroup(AuthorizedGroupRef request,
            DurableMessageHandler handler, CallContext ctx) {
        return subscribeGroup(request, handler, new GroupSubscriptionListener() { }, ctx);
    }

    CompletionStage<Void> unsubscribeGroup(GroupSubscription subscription, CallContext ctx) {
        return service.adminCall(ctx, false, (c, im) -> {
            if (subscription == null) throw invalid();
            im.unsubscribeGroup(subscription);
            return null;
        });
    }

    private <R, T> CompletionStage<T> adminInvoke(R request, CallContext ctx,
            java.util.function.BiFunction<CallContext, R, T> operation) {
        try {
            R frozen = freeze(request);
            return service.adminCall(ctx, false, (c, im) -> operation.apply(c, frozen));
        } catch (BusinessException failure) { return failed(failure); }
    }

    private static <T> Page<T> page(AdminPage<T> source) {
        Page<T> result = new Page<>();
        result.items = new ArrayList<>(source.items());
        result.nextCursor = source.hasMore() ? source.nextCursor() : null;
        return result;
    }
}
