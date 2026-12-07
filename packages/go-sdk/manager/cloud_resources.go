package manager

import (
	"context"
	"fmt"
	"github.com/aliyun/wuying-sdk-go/internal/business"
	m "github.com/aliyun/wuying-sdk-go/model"
	"github.com/google/uuid"
	"net/url"
	"strconv"
	"strings"
)

func (a *AgentManager) readDescribeWyDrives(ctx context.Context, r m.DescribeWyDrivesRequest) (m.DescribeWyDrivesResult, error) {
	out := m.DescribeWyDrivesResult{}
	raw, e := a.service.CloudResource(ctx, "drive", "", "DescribeWyDrives", "2025-07-30", r)
	if e != nil {
		return out, e
	}
	p := business.CloudPayload(raw)
	if nested, ok := raw["data"].(map[string]any); ok && raw["Data"] == nil {
		p = nested
	}
	p, e = normalizeWyDriveScalars(p)
	if e != nil {
		return out, e
	}
	out, e = business.Remarshal[m.DescribeWyDrivesResult](p)
	if e != nil {
		return out, e
	}
	drives := p["WyDrives"]
	if drives == nil {
		drives = p["wyDrives"]
	}
	rows, e := business.Remarshal[[]map[string]any](drives)
	if e != nil {
		return out, e
	}
	out.Drives = []m.WyDrive{}
	for _, row := range rows {
		row, e = normalizeWyDriveScalars(row)
		if e != nil {
			return out, e
		}
		drive, e := business.Remarshal[m.WyDrive](row)
		if e != nil {
			return out, e
		}
		out.Drives = append(out.Drives, drive)
	}
	out.RequestID, _ = raw["RequestId"].(string)
	if out.RequestID == "" {
		out.RequestID, _ = raw["requestId"].(string)
	}
	return out, nil
}

// Cloud byte counts may be decimal strings; keep the public result numeric, as in Node.
func normalizeWyDriveScalars(raw map[string]any) (map[string]any, error) {
	out := make(map[string]any, len(raw))
	for key, value := range raw {
		switch strings.ToLower(key) {
		case "totalsize", "usedsize":
			if text, ok := value.(string); ok {
				number, err := strconv.ParseInt(strings.TrimSpace(text), 10, 64)
				if err != nil {
					return nil, m.NewBusinessError("PROTOCOL_ERROR", "not_started")
				}
				value = number
			}
		case "capacitynotenough", "deletable", "enableautosync":
			value = value == true || value == "true"
		}
		out[key] = value
	}
	return out, nil
}

func (a *AgentManager) readDescribeWyDriveFiles(ctx context.Context, r wyDriveFilesPageRequest) (m.DescribeWyDriveFilesResult, error) {
	out := m.DescribeWyDriveFilesResult{}
	if r.RegionID == "" || r.WyDriveID == "" || r.PageSize < 0 || r.PageNumber < 0 {
		return out, invalid()
	}
	raw, e := a.service.CloudResource(ctx, "drive", r.RegionID, "DescribeWyDriveFiles", "2020-10-02", r)
	if e != nil {
		return out, e
	}
	out, e = business.Remarshal[m.DescribeWyDriveFilesResult](business.CloudPayload(raw))
	if e != nil {
		return out, e
	}
	files := business.CloudList(raw, "WyDriveFiles")
	if len(files) == 0 {
		files = business.CloudList(raw, "Files")
	}
	out.Files, e = business.Remarshal[[]m.WyDriveFile](files)
	out.RequestID = fmt.Sprint(raw["RequestId"])
	return out, e
}
func (a *AgentManager) GetDownloadURL(ctx context.Context, r m.GetDownloadUrlRequest) (m.DownloadUrlInfo, error) {
	if r.RegionID == "" || r.WyDriveID == "" || r.FileID == "" && r.FilePath == "" {
		return m.DownloadUrlInfo{}, invalid()
	}
	raw, e := a.service.CloudResource(ctx, "drive", r.RegionID, "GetDownloadUrl", "2020-10-02", r)
	if e != nil {
		return m.DownloadUrlInfo{}, e
	}
	return business.Remarshal[m.DownloadUrlInfo](business.CloudPayload(raw))
}
func (a *AgentManager) DeleteWyDriveFile(ctx context.Context, r m.DeleteWyDriveFileRequest) error {
	if r.RegionID == "" || r.WyDriveID == "" || r.FileID == "" && r.FilePath == "" {
		return invalid()
	}
	_, e := a.service.CloudResource(ctx, "drive", r.RegionID, "DeleteWyDriveFile", "2020-10-02", r)
	return e
}
func (a *AgentManager) readListAgentKnowledgeSpaces(ctx context.Context, r m.ListAgentKnowledgeSpacesRequest) ([]m.KnowledgeSpace, error) {
	if r.AgentID == "" || r.AgentType == "" {
		return nil, invalid()
	}
	raw, e := a.service.CloudResource(ctx, "knowledge", "", "AnonymousListAgentKnowledgeSpaces", "2020-10-02", r)
	if e != nil {
		return nil, e
	}
	return business.Remarshal[[]m.KnowledgeSpace](business.CloudList(raw, "KnowledgeSpaces"))
}
func (a *AgentManager) readListKnowledgeFiles(ctx context.Context, r knowledgeFilesPageRequest) (m.ListKnowledgeFilesResult, error) {
	out := m.ListKnowledgeFilesResult{}
	if r.KnowledgeSpaceID == "" || r.PageNumber < 0 || r.PageSize < 0 {
		return out, invalid()
	}
	raw, e := a.service.CloudResource(ctx, "knowledge", "", "AnonymousListKnowledgeFiles", "2020-10-02", r)
	if e != nil {
		return out, e
	}
	out, e = business.Remarshal[m.ListKnowledgeFilesResult](business.CloudPayload(raw))
	out.RequestID = fmt.Sprint(raw["RequestId"])
	return out, e
}
func (a *AgentManager) DownloadKnowledgeFiles(ctx context.Context, r m.DownloadKnowledgeFilesRequest) ([]m.DownloadKnowledgeFileResult, error) {
	if r.KnowledgeSpaceID == "" || len(r.Files) == 0 {
		return nil, invalid()
	}
	for _, f := range r.Files {
		if f.FileID == "" {
			return nil, invalid()
		}
	}
	id := r.UUID
	if id == "" {
		id = uuid.NewString()
	}
	out := []m.DownloadKnowledgeFileResult{}
	acceptedTasks := []string{}
	acceptedSet := map[string]bool{}
	fail := func(cause error) error {
		if len(acceptedTasks) != 0 {
			return m.NewOperationTaskWaitError(acceptedTasks, cause)
		}
		return cause
	}
	for i, f := range r.Files {
		key := id + "-" + strconv.Itoa(i)
		raw, e := a.service.CloudResource(ctx, "knowledge", "", "AnonymousInitKnowledgeFileDownloadTasks", "2020-10-02", map[string]string{"knowledgeSpaceId": r.KnowledgeSpaceID, "uuid": key, "files.1.FileId": f.FileID, "files.1.FileName": f.FileName, "files.1.FilePath": f.FilePath})
		// A successful body can accompany a post-response Client close. Keep
		// every original task identity before classifying the composite error.
		tasks := business.CloudList(raw, "Tasks")
		if len(tasks) == 1 {
			row, err := business.Remarshal[map[string]any](tasks[0])
			if err == nil {
				if id, ok := row["TaskId"].(string); ok && id != "" {
					if !acceptedSet[id] {
						acceptedTasks = append(acceptedTasks, id)
						acceptedSet[id] = true
					}
				}
			}
		}
		if e != nil {
			return nil, fail(e)
		}
		if len(tasks) != 1 {
			return nil, fail(m.NewBusinessError("PROTOCOL_ERROR", "unknown"))
		}
		t, e := business.Remarshal[map[string]any](tasks[0])
		if e != nil {
			return nil, fail(m.NewBusinessError("PROTOCOL_ERROR", "unknown"))
		}
		taskID, _ := t["TaskId"].(string)
		if taskID == "" {
			return nil, fail(m.NewBusinessError("PROTOCOL_ERROR", "unknown"))
		}
		result, e := a.service.CloudResource(ctx, "knowledge", "", "AnonymousStartKnowledgeFileDownloadTasks", "2020-10-02", map[string]string{"knowledgeSpaceId": r.KnowledgeSpaceID, "uuid": key, "taskIds.1": taskID})
		if e != nil {
			return nil, fail(e)
		}
		matches := []map[string]any{}
		for _, raw := range business.CloudList(result, "TaskResults") {
			value, _ := business.Remarshal[map[string]any](raw)
			if value["TaskId"] == taskID {
				matches = append(matches, value)
			}
		}
		if len(matches) != 1 {
			return nil, fail(m.NewBusinessError("PROTOCOL_ERROR", "unknown"))
		}
		downloadURL := fmt.Sprint(matches[0]["Url"])
		parsed, parseErr := url.Parse(downloadURL)
		if parseErr != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil {
			return nil, fail(m.NewBusinessError("PROTOCOL_ERROR", "unknown"))
		}
		out = append(out, m.DownloadKnowledgeFileResult{TaskID: taskID, FileID: f.FileID, FileName: f.FileName, URL: downloadURL})
	}
	return out, nil
}

type wyDriveFilesPageRequest struct {
	m.DescribeWyDriveFilesRequest
	PageSize   int `json:"pageSize,omitempty"`
	PageNumber int `json:"pageNumber,omitempty"`
}
type knowledgeFilesPageRequest struct {
	m.ListKnowledgeFilesRequest
	PageSize   int `json:"pageSize,omitempty"`
	PageNumber int `json:"pageNumber,omitempty"`
}
