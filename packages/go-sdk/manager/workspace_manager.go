package manager

import (
	"context"
	"github.com/aliyun/wuying-sdk-go/internal/business"
	m "github.com/aliyun/wuying-sdk-go/model"
	"strings"
)

type WorkspaceManager struct{ service servicePort }

func NewWorkspaceManager(s *business.Service) *WorkspaceManager { return &WorkspaceManager{service: s} }
func workspace(value any) (m.Workspace, error) {
	v, e := business.Remarshal[map[string]any](value)
	if e != nil || stringField(v, "workspaceRef") == "" {
		return m.Workspace{}, m.NewBusinessError("PROTOCOL_ERROR", "not_started")
	}
	return m.Workspace{WorkspaceID: stringField(v, "workspaceRef"), Name: stringField(v, "name"), DisplayPath: stringField(v, "displayPath")}, nil
}
func (a *WorkspaceManager) readListWorkspaces(ctx context.Context, r m.WorkspaceQuery) (m.Snapshot[m.WorkspacePage], error) {
	var out m.Snapshot[m.WorkspacePage]
	if r.RuntimeID == "" {
		return out, invalid()
	}
	s, e := remoteSnapshot[map[string]any](ctx, a.service, m.ConversationRef{RuntimeRef: r.RuntimeRef}, "workspaces", map[string]any{"parentRef": r.ParentWorkspaceID})
	if e != nil {
		return out, e
	}
	out.Projection = s.Projection
	out.Data.Current, e = workspace(s.Data["current"])
	if e != nil {
		return out, e
	}
	rows, ok := s.Data["entries"].([]any)
	if !ok {
		return out, m.NewBusinessError("PROTOCOL_ERROR", "not_started")
	}
	out.Data.Entries = []m.Workspace{}
	for _, v := range rows {
		x, e := workspace(v)
		if e != nil {
			return out, e
		}
		out.Data.Entries = append(out.Data.Entries, x)
	}
	out.Data.ParentWorkspaceID = stringField(s.Data, "parentRef")
	out.Data.Truncated = s.Data["truncated"] == true
	return out, nil
}
func (a *WorkspaceManager) CreateWorkspace(ctx context.Context, r m.CreateWorkspaceRequest) (m.Workspace, error) {
	if r.RuntimeID == "" || strings.TrimSpace(r.Name) == "" {
		return m.Workspace{}, invalid()
	}
	v, e := a.service.Call(ctx, m.ConversationRef{RuntimeRef: r.RuntimeRef}, "gateway.createWorkspace", map[string]any{"name": r.Name})
	if e != nil {
		return m.Workspace{}, e
	}
	return workspace(v)
}
