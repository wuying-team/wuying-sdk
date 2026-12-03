package business

import (
	"encoding/json"
	m "github.com/aliyun/wuying-sdk-go/model"
	"math"
	"net/url"
	"strings"
)

func nativeRequest(r m.NativeContractRequest, write bool) error {
	fields := map[string]string{"agentRoutingConfig": "", "catalogMetadata": "", "conversationHistorySnapshot": "conversationId includeTurnResults includeArtifacts includeFileSnapshots", "pendingInteractionSnapshot": "conversationId", "decisionEvents": "conversationId", "nativeAttachmentPreview": "attachmentId conversationId", "workspaceFiles": "conversationId operation parameters", "remotePreview": "conversationId operation relativePath attachmentId previewSessionId resourcePath range"}
	if write {
		fields = map[string]string{"artifact.save": "conversationId id kind data turnId status title messageId createdAt", "nativeAttachmentDelete": "attachmentId conversationId", "ownerAttachmentUploadBytes": "conversationId fileName mime bytesBase64 source", "ownerDraftCloudStage": "draftId conversationId uploadId fileName size mime sourceOssUrl sourceOrigin sourceFileId sourceWyDriveId source", "conversation.delete": "conversationId", "conversation.fork": "conversationId turnId targetConversationId", "conversation.promote": "conversationId", "conversation.context": "conversationId sourceMode targetMode trigger"}
	}
	allowed, ok := fields[r.Kind]
	if !ok || r.RuntimeID == "" || len(r.RuntimeID) > 256 || len(r.ConversationID) > 256 {
		return failure("INVALID_ARGUMENT")
	}
	for key := range r.Params {
		if !strings.Contains(" "+allowed+" ", " "+key+" ") {
			return failure("INVALID_ARGUMENT")
		}
	}
	if v := r.Params["conversationId"]; v != nil && v != r.ConversationID {
		return failure("FORBIDDEN")
	}
	if r.Kind == "workspaceFiles" {
		op := text(r.Params["operation"])
		keys := map[string]string{"tree": "path maxDepth maxEntries includeHidden", "preview": "path maxTextBytes maxMediaBytes", "search": "query maxResults includeHidden", "download": "path"}
		allowed, ok := keys[op]
		if !ok {
			return failure("INVALID_ARGUMENT")
		}
		for key := range obj(r.Params["parameters"]) {
			if !strings.Contains(" "+allowed+" ", " "+key+" ") {
				return failure("INVALID_ARGUMENT")
			}
		}
	}
	if r.Kind == "remotePreview" {
		p := r.Params
		op := text(p["operation"])
		if op != "create" && op != "read" && op != "touch" && op != "release" && op != "manifest" {
			return failure("INVALID_ARGUMENT")
		}
		if op == "read" {
			path := text(p["resourcePath"])
			u, e := url.Parse(path)
			if e != nil || u.IsAbs() || u.User != nil || u.Fragment != "" || u.Query().Has("sessionId") || path != "asset" && !strings.HasPrefix(path, "resources/") || strings.ContainsAny(path, "\\\x00\r\n") {
				return failure("INVALID_ARGUMENT")
			}
			for _, segment := range strings.Split(u.Path, "/") {
				if segment == "." || segment == ".." {
					return failure("INVALID_ARGUMENT")
				}
			}
			if raw := obj(p["range"]); raw != nil && len(raw) > 0 {
				if len(raw) != 2 {
					return failure("INVALID_ARGUMENT")
				}
				begin, end := nativeNumber(raw["begin"]), nativeNumber(raw["end"])
				if begin < 0 || end <= begin || end-begin > 1048576 || end > 1073741824 {
					return failure("INVALID_ARGUMENT")
				}
			} else if path == "asset" {
				return failure("INVALID_ARGUMENT")
			}
		}
	}
	raw, e := json.Marshal(r.Params)
	if e != nil || len(raw) > 16*1024*1024 {
		return failure("INVALID_ARGUMENT")
	}
	return nil
}
func nativeNumber(v any) float64 {
	switch n := v.(type) {
	case float64:
		if !math.IsNaN(n) && !math.IsInf(n, 0) && math.Trunc(n) == n {
			return n
		}
	case json.Number:
		f, e := n.Float64()
		if e == nil && math.Trunc(f) == f {
			return f
		}
	case int:
		return float64(n)
	case int64:
		return float64(n)
	}
	return -1
}
