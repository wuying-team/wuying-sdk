package com.aliyun.wuying.sdk.manager;

import static com.aliyun.wuying.sdk.internal.business.Values.*;
import static com.aliyun.wuying.sdk.internal.business.Values.error;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.business.*;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;

import java.util.*;
import java.util.concurrent.CompletionStage;

public final class AttachmentManager extends BaseManager {
    public AttachmentManager(BusinessService service) {
        super(service);
    }

    public CompletionStage<StagedAttachment> stageAttachment(
            StageAttachmentRequest request, CallContext ctx) {
        try {
            service.check();
            StageAttachmentRequest r = freeze(request);
            r.data = request.data == null ? null : request.data.clone();
            return service.submit(
                    ctx,
                    c -> {
                        ref(r);
                        return service.attachments.stage(c, r);
                    });
        } catch (BusinessException e) {
            return failed(e);
        }
    }

    public CompletionStage<StateResult> discardAttachment(AttachmentRef request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    ref(r);
                    if (empty(r.attachmentId)) {
                        throw invalid();
                    }
                    return service.attachments.discard(c, r);
                });
    }

    public CompletionStage<AttachmentAccess> getAttachmentAccess(
            AttachmentAccessRequest request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    ref(r);
                    if (empty(r.attachmentId)) {
                        throw invalid();
                    }
                    return service.attachments.access(c, r);
                });
    }

    public CompletionStage<StagedAttachment> stageDraftAttachment(
            StageDraftAttachmentRequest request, CallContext ctx) {
        try {
            StageDraftAttachmentRequest r = freeze(request);
            r.data = request.data == null ? null : request.data.clone();
            return service.submit(ctx, c -> service.attachments.stageDraft(c, r));
        } catch (BusinessException e) {
            return failed(e);
        }
    }

        public CompletionStage<DraftAttachmentPage> listDraftAttachments(DraftRef request, CallContext ctx) { return listDraftAttachments(request, null, ctx); }
    public CompletionStage<DraftAttachmentPage> listDraftAttachments(DraftRef request, ListOptions options, CallContext ctx) { try { final ListOptions frozenOptions=ListPagination.copy(options); final DraftRef frozenRequest=request==null?null:freeze(request); return readListDraftAttachments(frozenRequest, ctx).thenApply(v -> { DraftAttachmentPage result=ListPagination.metadata(lists.page("listDraftAttachments", frozenRequest, frozenOptions,v.data.items),new DraftAttachmentPage());result.projection=v.projection;result.runtimeId=v.data.runtimeId;result.draftId=v.data.draftId;result.remoteUpload=v.data.remoteUpload;return result; }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<Snapshot<DraftSnapshot>> readListDraftAttachments(DraftRef request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    draft(r);
                    return service.remote(
                            c,
                            r.runtimeId,
                            "draft.list",
                            object("draftId", r.draftId),
                            DraftSnapshot.class);
                });
    }

    public CompletionStage<List<CommittedAttachment>> commitDraftAttachments(
            DraftAttachmentRequest request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    draft(r);
                    NodeQueries.required(r.conversationId);
                    ids(r.attachmentIds);
                    JsonNode result =
                            service.call(
                                    c,
                                    r.runtimeId,
                                    "gateway.commitDraftAttachments",
                                    object(
                                            "draftId",
                                            r.draftId,
                                            "conversationId",
                                            r.conversationId,
                                            "attachmentIds",
                                            r.attachmentIds));
                    ConversationRef ref = new ConversationRef();
                    ref.runtimeId = r.runtimeId;
                    ref.conversationId = r.conversationId;
                    service.attachments.committed(c, r, result);
                    List<CommittedAttachment> out = new ArrayList<>();
                    for (JsonNode row : result) {
                        ObjectNode value = ((ObjectNode) row).deepCopy();
                        value.put("attachmentId", text(row, "id"));
                        out.add(Json.convert(value, CommittedAttachment.class));
                    }
                    return out;
                });
    }

    public CompletionStage<StateResult> discardDraftAttachments(
            DraftAttachmentRequest request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    draft(r);
                    ids(r.attachmentIds);
                    JsonNode result =
                            service.call(
                                    c,
                                    r.runtimeId,
                                    "gateway.discardDraftAttachments",
                                    object("draftId", r.draftId, "attachmentIds", r.attachmentIds));
                    if (!result.path("ok").asBoolean())
                        throw new BusinessException("PROTOCOL_ERROR", "unknown");
                    service.attachments.discarded(r);
                    StateResult state = new StateResult();
                    state.state = "discarded";
                    return state;
                });
    }

    public CompletionStage<Snapshot<AttachmentPreview>> getDraftAttachmentPreview(
            DraftPreviewRequest request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    draft(r);
                    NodeQueries.required(r.attachmentId);
                    return service.remote(
                            c,
                            r.runtimeId,
                            "draft.preview",
                            object("draftId", r.draftId, "attachmentId", r.attachmentId),
                            AttachmentPreview.class);
                });
    }

    public CompletionStage<Attachment> attachCloudFile(AttachCloudFileRequest request, CallContext ctx) {
        return invoke(request, ctx, (c, r) -> {
            ref(r);
            NodeQueries.required(r.clientCommandId);
            if (!r.clientCommandId.matches("(?i)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}") || r.file == null) throw invalid();
            for (String value : new String[]{r.file.regionId,r.file.driveId,r.file.fileId}) {
                NodeQueries.required(value);
                if (!value.equals(value.trim()) || value.length()>256) throw invalid();
            }
            if (r.file.storageEnvironment != null && !r.file.storageEnvironment.isEmpty()
                    && !Arrays.asList("online","pre").contains(r.file.storageEnvironment)) throw invalid();
            String method="gateway.attachImGroupFile";
            service.queries.advertised(c,r.runtimeId,method);
            ObjectNode params=object("schemaVersion",1,"conversationId",r.conversationId,
                    "operationId",r.clientCommandId,"regionId",r.file.regionId,"driveId",r.file.driveId,"fileId",r.file.fileId);
            if (r.file.storageEnvironment != null && !r.file.storageEnvironment.isEmpty()) params.put("storageEnvironment",r.file.storageEnvironment);
            JsonNode raw=service.call(c,r.runtimeId,method,params);
            return decodeCloudFileAttachment(raw,r);
        });
    }

    static Attachment decodeCloudFileAttachment(JsonNode raw,AttachCloudFileRequest r) {
            if (!raw.isObject() || !raw.path("schemaVersion").isIntegralNumber()
                    || !raw.path("schemaVersion").canConvertToInt() || raw.path("schemaVersion").intValue()!=1
                    || !raw.path("conversationId").isTextual() || !text(raw,"conversationId").equals(r.conversationId)
                    || !raw.path("operationId").isTextual() || !text(raw,"operationId").equals(r.clientCommandId)
                    || !raw.path("state").isTextual() || !text(raw,"state").equals("ready"))
                throw new BusinessException("PROTOCOL_ERROR","unknown");
            ObjectNode value=Json.object();
            for (String[] field:new String[][]{{"attachmentId","attachmentId"},{"fileName","name"},{"mimeType","mime"}}) {
                if(!raw.path(field[0]).isTextual() || text(raw,field[0]).trim().isEmpty()) throw new BusinessException("PROTOCOL_ERROR","unknown");
                value.set(field[1],raw.get(field[0]));
            }
            if(!raw.path("sizeBytes").isIntegralNumber() || !raw.path("sizeBytes").canConvertToLong())
                throw new BusinessException("PROTOCOL_ERROR","unknown");
            long size=raw.path("sizeBytes").longValue();
            if(size<1 || size>10485760) throw new BusinessException("PROTOCOL_ERROR","unknown");
            value.put("size",String.valueOf(size));
            if(raw.has("kind")) {
                if(!raw.get("kind").isTextual() || !Arrays.asList("image","text","file","folder").contains(text(raw,"kind")))
                    throw new BusinessException("PROTOCOL_ERROR","unknown");
                value.set("kind",raw.get("kind"));
            }
            return Json.convert(value,Attachment.class);
    }

    private static void draft(DraftRef r) {
        NodeQueries.required(r.runtimeId);
        NodeQueries.required(r.draftId);
        if (r.draftId.length() > 512) throw invalid();
    }

    private static void ids(List<String> values) {
        if (values == null || values.isEmpty() || values.size() > 2048) throw invalid();
        Set<String> seen = new HashSet<>();
        for (String id : values) {
            NodeQueries.required(id);
            if (!seen.add(id)) throw invalid();
        }
    }
}
