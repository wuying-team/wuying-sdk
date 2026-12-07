package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.Await;
import com.aliyun.wuying.sdk.internal.http.HttpRpc;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;

import java.net.*;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.concurrent.locks.ReentrantLock;

/** Instance/session-bound attachment upload choreography; signed URLs are never cached. */
public final class AttachmentService {
    private static final class Upload {
        String runtime, installation, session, conversation, draft;
        JsonNode ref;
        boolean committed;
    }

    private final BusinessService service;
    private final ReentrantLock gate = new ReentrantLock();
    private final Map<String, Upload> uploads = new HashMap<>();

    public AttachmentService(BusinessService service) {
        this.service = service;
    }

    private Upload upload(CallContext ctx, ConversationRef ref, String id) {
        BusinessService.Target target = service.runtime(ctx, ref.runtimeId);
        Upload u = uploads.get(id);
        if (u == null
                || !u.runtime.equals(ref.runtimeId)
                || !u.conversation.equals(ref.conversationId)
                || !u.installation.equals(target.installation)
                || !u.session.equals(target.session)) {
            throw error("NOT_FOUND");
        }
        return u;
    }

    public StagedAttachment stage(CallContext ctx, StageAttachmentRequest r) {
        return stage(ctx, r, null, null);
    }

    public StagedAttachment stageDraft(CallContext c, StageDraftAttachmentRequest request) {
        NodeQueries.required(request.runtimeId);
        NodeQueries.required(request.draftId);
        NodeQueries.required(request.uploadId);
        if (request.draftId.length() > 512 || request.uploadId.length() > 128)
            throw error("INVALID_ARGUMENT");
        StageAttachmentRequest r = new StageAttachmentRequest();
        r.runtimeId = request.runtimeId;
        r.data = request.data;
        r.name = request.name;
        r.mime = request.mime;
        r.conversationId = "";
        BusinessService.Target target = service.runtime(c, r.runtimeId);
        String id =
                hash(
                        Json.tree(
                                Arrays.asList(
                                        target.tenant,
                                        service.messaging(c).userId(),
                                        target.runtime,
                                        target.installation,
                                        request.draftId,
                                        request.uploadId)));
        return stage(c, r, request.draftId, id);
    }

    private StagedAttachment stage(
            CallContext ctx, StageAttachmentRequest r, String explicitDraft, String uploadKey) {
        if (r.data == null
                || r.data.length < 1
                || r.data.length > 10 * 1024 * 1024
                || r.name == null
                || r.name.trim().isEmpty()
                || r.name.indexOf('/') >= 0
                || r.name.indexOf('\\') >= 0
                || r.name.chars().anyMatch(Character::isISOControl)) {
            throw error("INVALID_ARGUMENT");
        }
        Await.lock(ctx, gate, service.life);
        try {
            if (uploads.size() >= 128) {
                throw error("BUSINESS_REJECTED");
            }
            if (explicitDraft == null) {
                boolean found = false;
                for (Conversation c : service.conversationView(ctx, r).conversations) {
                    found |= c.conversationId.equals(r.conversationId);
                }
                if (!found) {
                    throw error("SYNC_NOT_READY");
                }
            }
            BusinessService.Target t = service.runtime(ctx, r.runtimeId);
            String draft = explicitDraft == null ? UUID.randomUUID().toString() : explicitDraft,
                    mime = fallback(r.mime, "application/octet-stream"),
                    digest = Json.hash(r.data).substring(7);
            String stageKey = uploadKey == null ? null : "draftUpload/" + uploadKey;
            String stageScope = service.messaging(ctx).state().scope;
            String stageHash =
                    hash(
                            object(
                                    "draft",
                                    draft,
                                    "name",
                                    r.name,
                                    "mime",
                                    mime,
                                    "size",
                                    r.data.length,
                                    "sha256",
                                    digest));
            if (stageKey != null) {
                JsonNode prior = service.database.get(stageScope, stageKey);
                if (prior != null) {
                    if (!text(prior, "hash").equals(stageHash)) throw error("CONFLICT");
                    if (prior.has("result"))
                        return Json.convert(prior.get("result"), StagedAttachment.class);
                } else service.database.put(stageScope, stageKey, object("hash", stageHash));
            }
            JsonNode result =
                    service.call(
                            ctx,
                            r.runtimeId,
                            "gateway.stageAttachmentRemote",
                            object(
                                    "draftId",
                                    draft,
                                    "conversationId",
                                    r.conversationId,
                                    "fileName",
                                    r.name,
                                    "mime",
                                    mime,
                                    "size",
                                    r.data.length,
                                    "sha256",
                                    digest,
                                    "source",
                                    "picker",
                                    "idempotencyKey",
                                    uploadKey == null ? draft : uploadKey));
            JsonNode staged = result.path("staged"), transfer = result.path("transfer");
            if (!text(staged, "draftId").equals(draft)) {
                throw error("PROTOCOL_ERROR");
            }
            if (!text(transfer, "state").equals("ready")) {
                JsonNode parts = transfer.path("parts");
                if (!text(transfer, "state").equals("uploading")
                        || !parts.isArray()
                        || parts.size() != 1) {
                    throw error("UNSUPPORTED");
                }
                JsonNode part = parts.get(0);
                if (!number(part, "partNumber").equals("1")
                        || !text(part, "method").equals("PUT")) {
                    throw error("PROTOCOL_ERROR");
                }
                Map<String, String> headers = new LinkedHashMap<>();
                JsonNode values = part.path("headers");
                if (!values.isMissingNode() && !values.isNull() && !values.isObject()) {
                    throw error("PROTOCOL_ERROR");
                }
                values.fields()
                        .forEachRemaining(
                                e -> {
                                    if (!e.getValue().isTextual()) {
                                        throw error("PROTOCOL_ERROR");
                                    }
                                    headers.put(e.getKey(), e.getValue().asText());
                                });
                URI url;
                try {
                    url = URI.create(text(part, "url"));
                    HttpRpc.secureUpload(url);
                } catch (RuntimeException e) {
                    throw error("PROTOCOL_ERROR");
                }
                String etag = service.http.upload(ctx, url, headers, r.data);
                staged =
                        service.call(
                                ctx,
                                r.runtimeId,
                                "gateway.completeAttachmentUpload",
                                object(
                                        "attachmentId",
                                        text(staged.path("attachment"), "id"),
                                        "transferId",
                                        text(transfer, "id"),
                                        "completedParts",
                                        Collections.singletonList(
                                                object("PartNumber", 1, "ETag", etag)),
                                        "sha256",
                                        digest));
            }
            JsonNode a = staged.path("attachment");
            if (!text(staged, "draftId").equals(draft)
                    || !text(staged, "status").equals("ready")
                    || !text(a, "name").equals(r.name)
                    || !number(a, "size").equals(String.valueOf(r.data.length))
                    || !text(a, "mime").equals(mime)
                    || text(a, "id").isEmpty()
                    || !Arrays.asList("image", "text", "file").contains(text(a, "kind"))) {
                throw error("PROTOCOL_ERROR");
            }
            service.check();
            if (!service.current(t)) {
                throw new BusinessException("OUTCOME_UNKNOWN", "unknown");
            }
            Upload u = new Upload();
            u.runtime = r.runtimeId;
            u.installation = t.installation;
            u.session = t.session;
            u.conversation = r.conversationId;
            u.draft = draft;
            u.ref = a.deepCopy();
            uploads.put(text(a, "id"), u);
            JsonNode receipt =
                    object(
                            "attachmentId",
                            text(a, "id"),
                            "name",
                            r.name,
                            "mime",
                            mime,
                            "size",
                            String.valueOf(r.data.length),
                            "expiresAt",
                            text(staged, "expiresAt"));
            if (stageKey != null)
                service.database.put(
                        stageScope, stageKey, object("hash", stageHash, "result", receipt));
            return Json.convert(receipt, StagedAttachment.class);
        } finally {
            gate.unlock();
        }
    }

    public ObjectNode prepare(CallContext ctx, SendRequest r) {
        Await.lock(ctx, gate, service.life);
        try {
            Set<String> seen = new HashSet<>();
            List<Upload> bound = new ArrayList<>();
            for (String id : r.attachmentIds) {
                if (!seen.add(id)) {
                    throw error("INVALID_ARGUMENT");
                }
                Upload u = upload(ctx, r, id);
                bound.add(u);
                if (u.committed) {
                    continue;
                }
                JsonNode result =
                        service.call(
                                ctx,
                                r.runtimeId,
                                "gateway.commitDraftAttachments",
                                object(
                                        "draftId",
                                        u.draft,
                                        "conversationId",
                                        r.conversationId,
                                        "attachmentIds",
                                        Collections.singletonList(id)));
                if (!result.isArray() || result.size() != 1) {
                    throw error("PROTOCOL_ERROR");
                }
                JsonNode a = result.get(0);
                if (text(a, "id").isEmpty() || !sameRef(a, u.ref)) {
                    throw error("PROTOCOL_ERROR");
                }
                u.ref = a.deepCopy();
                u.committed = true;
            }
            ArrayNode parts = Json.array();
            if (!r.text.isEmpty()) {
                parts.add(object("type", "text", "text", r.text));
            }
            for (Upload u : bound) {
                parts.add(
                        object(
                                "type",
                                "attachment",
                                "attachmentId",
                                text(u.ref, "id"),
                                "name",
                                text(u.ref, "name"),
                                "kind",
                                text(u.ref, "kind"),
                                "mime",
                                text(u.ref, "mime"),
                                "size",
                                u.ref.get("size")));
            }
            JsonNode prepared =
                    service.call(
                            ctx,
                            r.runtimeId,
                            "gateway.prepareAttachmentsForTurn",
                            object("conversationId", r.conversationId, "parts", parts));
            if (!prepared.isArray() || prepared.size() != parts.size()) {
                throw error("PROTOCOL_ERROR");
            }
            for (Upload u : bound) {
                int matches = 0;
                for (JsonNode p : prepared) {
                    if (text(p, "attachmentId").equals(text(u.ref, "id"))
                            && Arrays.asList(
                                            "local_path",
                                            "inline_text",
                                            "inline_image",
                                            "remote_url",
                                            "resource")
                                    .contains(text(p, "type"))) {
                        matches++;
                    }
                }
                if (matches != 1) {
                    throw error("PROTOCOL_ERROR");
                }
            }
            return object("inputParts", parts, "content", prepared);
        } finally {
            gate.unlock();
        }
    }

    public void committed(CallContext c, DraftAttachmentRequest request, JsonNode result) {
        if (!result.isArray() || result.size() != request.attachmentIds.size())
            throw new BusinessException("PROTOCOL_ERROR", "unknown");
        BusinessService.Target target = service.runtime(c, request.runtimeId);
        Await.lock(c, gate, service.life);
        try {
            Set<String> ids = new HashSet<>();
            List<Upload> staged = new ArrayList<>();
            for (JsonNode row : result) {
                String id = text(row, "id");
                if (id.isEmpty()
                        || !ids.add(id)
                        || !Arrays.asList("image", "text", "file", "folder")
                                .contains(text(row, "kind")))
                    throw new BusinessException("PROTOCOL_ERROR", "unknown");
                Upload upload = new Upload();
                upload.runtime = request.runtimeId;
                upload.installation = target.installation;
                upload.session = target.session;
                upload.draft = request.draftId;
                upload.conversation = request.conversationId;
                upload.ref = row.deepCopy();
                upload.committed = true;
                staged.add(upload);
            }
            if (uploads.size() + staged.size() > 128) throw error("OVERLOADED");
            for (String id : request.attachmentIds) {
                Upload old = uploads.get(id);
                if (old != null
                        && old.runtime.equals(request.runtimeId)
                        && old.draft.equals(request.draftId)) uploads.remove(id);
            }
            for (Upload upload : staged) uploads.put(text(upload.ref, "id"), upload);
        } finally {
            gate.unlock();
        }
    }

    public void discarded(DraftAttachmentRequest request) {
        gate.lock();
        try {
            for (String id : request.attachmentIds) {
                Upload old = uploads.get(id);
                if (old != null
                        && old.runtime.equals(request.runtimeId)
                        && old.draft.equals(request.draftId)
                        && !old.committed) uploads.remove(id);
            }
        } finally {
            gate.unlock();
        }
    }

    private static boolean sameRef(JsonNode a, JsonNode b) {
        for (String key : new String[] {"name", "kind", "mime"}) {
            if (!text(a, key).equals(text(b, key))) {
                return false;
            }
        }
        return number(a, "size").equals(number(b, "size"));
    }

    public void accepted(SendRequest r) {
        gate.lock();
        try {
            for (String id : r.attachmentIds) {
                Upload u = uploads.get(id);
                if (u != null
                        && u.runtime.equals(r.runtimeId)
                        && u.conversation.equals(r.conversationId)
                        && u.committed) {
                    uploads.remove(id);
                }
            }
        } finally {
            gate.unlock();
        }
    }

    public StateResult discard(CallContext ctx, AttachmentRef r) {
        Await.lock(ctx, gate, service.life);
        try {
            Upload u = upload(ctx, r, r.attachmentId);
            if (u.committed) {
                throw error("CONFLICT");
            }
            JsonNode result =
                    service.call(
                            ctx,
                            r.runtimeId,
                            "gateway.discardDraftAttachments",
                            object(
                                    "draftId",
                                    u.draft,
                                    "attachmentIds",
                                    Collections.singletonList(r.attachmentId)));
            if (!result.path("ok").asBoolean()) {
                throw error("PROTOCOL_ERROR");
            }
            uploads.remove(r.attachmentId);
            StateResult state = new StateResult();
            state.state = "discarded";
            return state;
        } finally {
            gate.unlock();
        }
    }

    public AttachmentAccess access(CallContext ctx, AttachmentAccessRequest r) {
        if (!Arrays.asList("preview", "download").contains(r.purpose)) {
            throw error("INVALID_ARGUMENT");
        }
        boolean staged = false;
        Await.lock(ctx, gate, service.life);
        try {
            try {
                upload(ctx, r, r.attachmentId);
                staged = true;
            } catch (BusinessException error) {
                if (!error.getCode().equals("NOT_FOUND")) {
                    throw error;
                }
            }
        } finally {
            gate.unlock();
        }
        if (!staged) {
            boolean owns = false;
            for (Projector.Entry entry : service.view(ctx, r.runtimeId).entries) {
                if (entry.source().equals("store")
                        && entry.type().equals("attachment")
                        && !text(entry.p, "op").equals("delete")
                        && text(entry.p, "attachment_id").equals(r.attachmentId)
                        && (text(entry.p, "conversation_id").equals(r.conversationId)
                                || text(entry.p, "root_conversation_id")
                                        .equals(r.conversationId))) {
                    owns = true;
                }
            }
            if (!owns) {
                throw error("NOT_FOUND");
            }
        }
        JsonNode result =
                service.call(
                        ctx,
                        r.runtimeId,
                        "gateway.getAttachmentHostPreview",
                        object("attachmentId", r.attachmentId));
        if (!text(result, "attachmentId").equals(r.attachmentId)) {
            throw error("PROTOCOL_ERROR");
        }
        URI url;
        try {
            url = URI.create(text(result, "previewUrl"));
            HttpRpc.secureUpload(url);
        } catch (RuntimeException e) {
            throw error("UNSUPPORTED");
        }
        long expiry = expiry(url);
        if (expiry <= System.currentTimeMillis()) {
            throw error("NOT_FOUND");
        }
        AttachmentAccess access = new AttachmentAccess();
        access.url = url.toString();
        access.expiresAt = String.valueOf(expiry);
        return access;
    }

    static long expiry(URI uri) {
        try {
            Map<String, String> q = new HashMap<>();
            if (uri.getRawQuery() != null) {
                for (String part : uri.getRawQuery().split("&")) {
                    String[] p = part.split("=", 2);
                    if (q.put(
                                    URLDecoder.decode(p[0], "UTF-8"),
                                    p.length == 2 ? URLDecoder.decode(p[1], "UTF-8") : "")
                            != null) {
                        throw error("UNSUPPORTED");
                    }
                }
            }
            long result;
            if (q.containsKey("Expires")) {
                result = Math.multiplyExact(seconds(q.get("Expires")), 1000);
            } else {
                String date = q.getOrDefault("x-oss-date", q.get("X-Amz-Date")),
                        delta = q.getOrDefault("x-oss-expires", q.get("X-Amz-Expires"));
                long start =
                        LocalDateTime.parse(
                                        date,
                                        DateTimeFormatter.ofPattern(
                                                        "uuuuMMdd'T'HHmmss'Z'", Locale.ROOT)
                                                .withResolverStyle(
                                                        java.time.format.ResolverStyle.STRICT))
                                .toInstant(ZoneOffset.UTC)
                                .toEpochMilli();
                result = Math.addExact(start, Math.multiplyExact(seconds(delta), 1000));
            }
            if (result < 0 || result > 9007199254740991L) {
                throw error("UNSUPPORTED");
            }
            return result;
        } catch (Exception e) {
            throw error("UNSUPPORTED");
        }
    }

    private static long seconds(String value) {
        long n = Long.parseLong(value);
        if (n < 0 || n > 9007199254740L) {
            throw error("UNSUPPORTED");
        }
        return n;
    }
}
