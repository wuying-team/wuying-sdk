package manager

import (
	"context"
	m "github.com/aliyun/wuying-sdk-go/model"
)

// ListGroups returns one page. Use NextCursor for continuation.
func (a *ConversationManager) listGroups(ctx context.Context, q m.GroupDirectoryQuery) (m.Page[m.Group], error) {
	if _, e := listLimit(m.ListOptions{Limit: q.Limit, Cursor: q.Cursor}); e != nil {
		return m.Page[m.Group]{}, e
	}
	if q.Limit == 0 {
		q.Limit = 50
	}
	v, e := a.readListGroups(ctx, q)
	if e != nil {
		return m.Page[m.Group]{}, e
	}
	return m.Page[m.Group]{Items: v.Groups, NextCursor: optionalListCursor(v.NextCursor)}, nil
}

// ListGroupSyncStates returns one page. Use NextCursor for continuation.
func (a *ConversationManager) listGroupSyncStates(ctx context.Context, r m.RuntimeRef, opts ...m.ListOptions) (m.Page[m.GroupSyncState], error) {
	o, e := listOptions(opts)
	if e != nil {
		return m.Page[m.GroupSyncState]{}, e
	}
	scope := listScope(a, "ListGroupSyncStates", r)
	v, e := a.readListGroupSyncStates(ctx, r)
	if e != nil {
		return m.Page[m.GroupSyncState]{}, e
	}
	return paginateList(v, o, scope)
}

// ListExperts returns one page. Use NextCursor for continuation.
func (a *AgentManager) ListExperts(ctx context.Context, r m.ExpertQuery, opts ...m.ListOptions) (m.Page[m.Expert], error) {
	o, e := listOptions(opts)
	if e != nil {
		return m.Page[m.Expert]{}, e
	}
	scope := listScope(a, "ListExperts", r)
	v, e := a.readListExperts(ctx, r)
	if e != nil {
		return m.Page[m.Expert]{}, e
	}
	return paginateSnapshot(v, o, scope)
}

// DescribeCreditPackageAgents returns one page. Use NextCursor for continuation.
func (self *RuntimeManager) DescribeCreditPackageAgents(ctx context.Context, req *DescribeCreditPackageAgentsRequest, opts ...m.ListOptions) (m.Page[*m.CreditPackageAgent], error) {
	o, e := listOptions(opts)
	if e != nil {
		return m.Page[*m.CreditPackageAgent]{}, e
	}
	scope := listScope(self, "DescribeCreditPackageAgents", req)
	v, e := self.readDescribeCreditPackageAgents(ctx, req)
	if e != nil {
		return m.Page[*m.CreditPackageAgent]{}, e
	}
	return paginateList(v, o, scope)
}

// ListRuntimes returns one page. Use NextCursor for continuation.
func (a *RuntimeManager) ListRuntimes(ctx context.Context, opts ...m.ListOptions) (m.Page[m.Runtime], error) {
	o, e := listOptions(opts)
	if e != nil {
		return m.Page[m.Runtime]{}, e
	}
	scope := listScope(a, "ListRuntimes", nil)
	v, e := a.readListRuntimes(ctx)
	if e != nil {
		return m.Page[m.Runtime]{}, e
	}
	return paginateList(v, o, scope)
}

// ListDraftAttachments returns one page. Use NextCursor for continuation.
func (a *AttachmentManager) ListDraftAttachments(ctx context.Context, r m.DraftRef, opts ...m.ListOptions) (m.DraftAttachmentPage, error) {
	o, e := listOptions(opts)
	if e != nil {
		return m.DraftAttachmentPage{}, e
	}
	scope := listScope(a, "ListDraftAttachments", r)
	v, e := a.readListDraftAttachments(ctx, r)
	if e != nil {
		return m.DraftAttachmentPage{}, e
	}
	p, e := paginateList(v.Data.Items, o, scope)
	p.Projection = &v.Projection
	return m.DraftAttachmentPage{Page: p, DraftRef: v.Data.DraftRef, RemoteUpload: v.Data.RemoteUpload}, e
}

// ListWorkspaces returns one page. Use NextCursor for continuation.
func (a *WorkspaceManager) ListWorkspaces(ctx context.Context, r m.WorkspaceQuery, opts ...m.ListOptions) (m.WorkspaceList, error) {
	o, e := listOptions(opts)
	if e != nil {
		return m.WorkspaceList{}, e
	}
	scope := listScope(a, "ListWorkspaces", r)
	v, e := a.readListWorkspaces(ctx, r)
	if e != nil {
		return m.WorkspaceList{}, e
	}
	if v.Data.Truncated {
		return m.WorkspaceList{}, m.NewBusinessError("UNSUPPORTED", "not_started")
	}
	p, e := paginateList(v.Data.Entries, o, scope)
	p.Projection = &v.Projection
	return m.WorkspaceList{Page: p, Current: v.Data.Current, ParentWorkspaceID: v.Data.ParentWorkspaceID}, e
}

// ListAgents returns one page. Use NextCursor for continuation.
func (a *AgentManager) ListAgents(ctx context.Context, r m.RuntimeRef, opts ...m.ListOptions) (m.Page[m.Agent], error) {
	o, e := listOptions(opts)
	if e != nil {
		return m.Page[m.Agent]{}, e
	}
	scope := listScope(a, "ListAgents", r)
	v, e := a.readListAgents(ctx, r)
	if e != nil {
		return m.Page[m.Agent]{}, e
	}
	return paginateSnapshot(v, o, scope)
}

// ListAgentModels returns one page. Use NextCursor for continuation.
func (a *AgentManager) ListAgentModels(ctx context.Context, r m.AgentRef, opts ...m.ListOptions) (m.Page[m.Model], error) {
	o, e := listOptions(opts)
	if e != nil {
		return m.Page[m.Model]{}, e
	}
	scope := listScope(a, "ListAgentModels", r)
	v, e := a.readListAgentModels(ctx, r)
	if e != nil {
		return m.Page[m.Model]{}, e
	}
	return paginateSnapshot(v, o, scope)
}

// ListCategories returns one page. Use NextCursor for continuation.
func (self *SkillManager) ListCategories(ctx context.Context, req *ListCategoriesRequest, opts ...m.ListOptions) (m.Page[*m.SkillCategory], error) {
	o, e := listOptions(opts)
	if e != nil {
		return m.Page[*m.SkillCategory]{}, e
	}
	scope := listScope(self, "ListCategories", req)
	v, e := self.readListCategories(ctx, req)
	if e != nil {
		return m.Page[*m.SkillCategory]{}, e
	}
	return paginateList(v, o, scope)
}

// ListInstalledSkills returns one page. Use NextCursor for continuation.
func (self *SkillManager) ListInstalledSkills(ctx context.Context, req *ListInstalledSkillsRequest, opts ...m.ListOptions) (m.Page[*m.InstalledSkill], error) {
	o, e := listOptions(opts)
	if e != nil {
		return m.Page[*m.InstalledSkill]{}, e
	}
	scope := listScope(self, "ListInstalledSkills", req)
	v, e := self.readListInstalledSkills(ctx, req)
	if e != nil {
		return m.Page[*m.InstalledSkill]{}, e
	}
	return paginateList(v, o, scope)
}

// ListAgentAuthedSkills returns one page. Use NextCursor for continuation.
func (self *SkillManager) ListAgentAuthedSkills(ctx context.Context, req *ListAgentAuthedSkillsRequest, opts ...m.ListOptions) (m.Page[*m.AgentAuthedSkill], error) {
	o, e := listOptions(opts)
	if e != nil {
		return m.Page[*m.AgentAuthedSkill]{}, e
	}
	scope := listScope(self, "ListAgentAuthedSkills", req)
	v, e := self.readListAgentAuthedSkills(ctx, req)
	if e != nil {
		return m.Page[*m.AgentAuthedSkill]{}, e
	}
	if len(v.Skills) < int(v.TotalCount) {
		return m.Page[*m.AgentAuthedSkill]{}, m.NewBusinessError("UNSUPPORTED", "not_started")
	}
	return paginateList(v.Skills, o, scope)
}

// ListConversationHistory returns one page. Use NextCursor for continuation.
func (a *ConversationManager) ListConversationHistory(ctx context.Context, r m.ConversationHistoryQuery) (m.ConversationHistory, error) {
	if _, e := listLimit(m.ListOptions{Limit: r.Limit, Cursor: r.Cursor}); e != nil {
		return m.ConversationHistory{}, e
	}
	if r.Limit == 0 {
		r.Limit = 50
	}
	v, e := a.readListConversationHistory(ctx, r)
	if e != nil {
		return m.ConversationHistory{}, e
	}
	v.Data.Projection = &v.Projection
	return v.Data, nil
}

// DescribeCreditPackageAgents returns one page. Use NextCursor for continuation.
func (self *CreditManager) DescribeCreditPackageAgents(ctx context.Context, r *DescribeCreditPackageAgentsRequest, opts ...m.ListOptions) (m.Page[*m.CreditPackageAgent], error) {
	o, e := listOptions(opts)
	if e != nil {
		return m.Page[*m.CreditPackageAgent]{}, e
	}
	scope := listScope(self, "DescribeCreditPackageAgents", r)
	v, e := self.readDescribeCreditPackageAgents(ctx, r)
	if e != nil {
		return m.Page[*m.CreditPackageAgent]{}, e
	}
	return paginateList(v, o, scope)
}

// ListConversations returns one page. Use NextCursor for continuation.
func (a *ConversationManager) ListConversations(ctx context.Context, r m.ConversationQuery) (m.Page[m.Conversation], error) {
	if _, e := listLimit(m.ListOptions{Limit: r.Limit, Cursor: r.Cursor}); e != nil {
		return m.Page[m.Conversation]{}, e
	}
	if r.Limit == 0 {
		r.Limit = 50
	}
	v, e := a.readListConversations(ctx, r)
	if e != nil {
		return m.Page[m.Conversation]{}, e
	}
	v.Data.Projection = &v.Projection
	return v.Data, nil
}

// ListMembers returns one page. Use NextCursor for continuation.
func (a *ConversationManager) ListMembers(ctx context.Context, r m.MemberQuery, opts ...m.ListOptions) (m.Page[m.Member], error) {
	o, e := listOptions(opts)
	if e != nil {
		return m.Page[m.Member]{}, e
	}
	scope := listScope(a, "ListMembers", r)
	v, e := a.readListMembers(ctx, r)
	if e != nil {
		return m.Page[m.Member]{}, e
	}
	return paginateSnapshot(v, o, scope)
}

// ListMessages returns one page. Use NextCursor for continuation.
func (a *ConversationManager) ListMessages(ctx context.Context, r m.MessageQuery) (m.Page[m.Message], error) {
	if _, e := listLimit(m.ListOptions{Limit: r.Limit, Cursor: r.Cursor}); e != nil {
		return m.Page[m.Message]{}, e
	}
	if r.Limit == 0 {
		r.Limit = 50
	}
	v, e := a.readListMessages(ctx, r)
	if e != nil {
		return m.Page[m.Message]{}, e
	}
	v.Data.Projection = &v.Projection
	return v.Data, nil
}

// ListExecutionActivity returns one page. Use NextCursor for continuation.
func (a *ConversationManager) ListExecutionActivity(ctx context.Context, r m.ConversationRef, opts ...m.ListOptions) (m.Page[m.ExecutionActivity], error) {
	o, e := listOptions(opts)
	if e != nil {
		return m.Page[m.ExecutionActivity]{}, e
	}
	scope := listScope(a, "ListExecutionActivity", r)
	v, e := a.readListExecutionActivity(ctx, r)
	if e != nil {
		return m.Page[m.ExecutionActivity]{}, e
	}
	return paginateSnapshot(v, o, scope)
}

// DescribeWyDrives returns one page. Use NextCursor for continuation.
func (a *AgentManager) DescribeWyDrives(ctx context.Context, r m.DescribeWyDrivesRequest, opts ...m.ListOptions) (m.WyDrivePage, error) {
	o, e := listOptions(opts)
	if e != nil {
		return m.WyDrivePage{}, e
	}
	scope := listScope(a, "DescribeWyDrives", r)
	v, e := a.readDescribeWyDrives(ctx, r)
	if e != nil {
		return m.WyDrivePage{}, e
	}
	p, e := paginateList(v.Drives, o, scope)
	return m.WyDrivePage{RequestID: v.RequestID, Page: p, TotalSize: v.TotalSize, UsedSize: v.UsedSize, CapacityNotEnough: v.CapacityNotEnough}, e
}

// DescribeWyDriveFiles returns one page. Use NextCursor for continuation.
func (a *AgentManager) DescribeWyDriveFiles(ctx context.Context, r m.DescribeWyDriveFilesRequest, opts ...m.ListOptions) (m.Page[m.WyDriveFile], error) {
	o, e := listOptions(opts)
	if e != nil {
		return m.Page[m.WyDriveFile]{}, e
	}
	scope := listScope(a, "DescribeWyDriveFiles", r)
	return numberedList(o, scope, func(page, size int) ([]m.WyDriveFile, int64, error) {
		v, e := a.readDescribeWyDriveFiles(ctx, wyDriveFilesPageRequest{DescribeWyDriveFilesRequest: r, PageNumber: page, PageSize: size})
		return v.Files, v.TotalCount, e
	})
}

// ListAgentKnowledgeSpaces returns one page. Use NextCursor for continuation.
func (a *AgentManager) ListAgentKnowledgeSpaces(ctx context.Context, r m.ListAgentKnowledgeSpacesRequest, opts ...m.ListOptions) (m.Page[m.KnowledgeSpace], error) {
	o, e := listOptions(opts)
	if e != nil {
		return m.Page[m.KnowledgeSpace]{}, e
	}
	scope := listScope(a, "ListAgentKnowledgeSpaces", r)
	v, e := a.readListAgentKnowledgeSpaces(ctx, r)
	if e != nil {
		return m.Page[m.KnowledgeSpace]{}, e
	}
	return paginateList(v, o, scope)
}

// ListKnowledgeFiles returns one page. Use NextCursor for continuation.
func (a *AgentManager) ListKnowledgeFiles(ctx context.Context, r m.ListKnowledgeFilesRequest, opts ...m.ListOptions) (m.Page[m.KnowledgeFile], error) {
	o, e := listOptions(opts)
	if e != nil {
		return m.Page[m.KnowledgeFile]{}, e
	}
	scope := listScope(a, "ListKnowledgeFiles", r)
	return numberedList(o, scope, func(page, size int) ([]m.KnowledgeFile, int64, error) {
		v, e := a.readListKnowledgeFiles(ctx, knowledgeFilesPageRequest{ListKnowledgeFilesRequest: r, PageNumber: page, PageSize: size})
		return v.Files, v.TotalCount, e
	})
}

// ListMemberCandidates returns one page. Use NextCursor for continuation.
func (a *ConversationManager) ListMemberCandidates(ctx context.Context, r m.ConversationRef, opts ...m.ListOptions) (m.Page[m.MemberCandidate], error) {
	o, e := listOptions(opts)
	if e != nil {
		return m.Page[m.MemberCandidate]{}, e
	}
	scope := listScope(a, "ListMemberCandidates", r)
	v, e := a.readListMemberCandidates(ctx, r)
	if e != nil {
		return m.Page[m.MemberCandidate]{}, e
	}
	return paginateSnapshot(v, o, scope)
}

// ListActiveExecutions returns one page. Use NextCursor for continuation.
func (a *ConversationManager) ListActiveExecutions(ctx context.Context, r m.ConversationRef, opts ...m.ListOptions) (m.ActiveExecutionPage, error) {
	o, e := listOptions(opts)
	if e != nil {
		return m.ActiveExecutionPage{}, e
	}
	scope := listScope(a, "ListActiveExecutions", r)
	v, e := a.readListActiveExecutions(ctx, r)
	if e != nil {
		return m.ActiveExecutionPage{}, e
	}
	p, e := paginateList(v.Data.Executions, o, scope)
	p.Projection = &v.Projection
	return m.ActiveExecutionPage{Page: p, Complete: v.Data.Complete}, e
}

// ListSidebarConversations returns one page. Use NextCursor for continuation.
func (a *ConversationManager) ListSidebarConversations(ctx context.Context, r m.SidebarRowsQuery) (m.Page[m.Conversation], error) {
	if _, e := listLimit(m.ListOptions{Limit: r.Limit, Cursor: r.Cursor}); e != nil {
		return m.Page[m.Conversation]{}, e
	}
	if r.Limit == 0 {
		r.Limit = 50
	}
	v, e := a.readListSidebarConversations(ctx, r)
	if e != nil {
		return m.Page[m.Conversation]{}, e
	}
	v.Data.Projection = &v.Projection
	return v.Data, nil
}

// ListConversationGroups returns one page. Use NextCursor for continuation.
func (a *ConversationManager) ListConversationGroups(ctx context.Context, r m.ConversationGroupQuery) (m.Page[m.SidebarGroup], error) {
	if _, e := listLimit(m.ListOptions{Limit: r.Limit, Cursor: r.Cursor}); e != nil {
		return m.Page[m.SidebarGroup]{}, e
	}
	if r.Limit == 0 {
		r.Limit = 50
	}
	v, e := a.readListConversationGroups(ctx, r)
	if e != nil {
		return m.Page[m.SidebarGroup]{}, e
	}
	v.Data.Projection = &v.Projection
	return v.Data, nil
}

// ListInteractions returns one page. Use NextCursor for continuation.
func (a *ConversationManager) ListInteractions(ctx context.Context, r m.InteractionQuery, opts ...m.ListOptions) (m.Page[m.Interaction], error) {
	o, e := listOptions(opts)
	if e != nil {
		return m.Page[m.Interaction]{}, e
	}
	scope := listScope(a, "ListInteractions", r)
	v, e := a.readListInteractions(ctx, r)
	if e != nil {
		return m.Page[m.Interaction]{}, e
	}
	return paginateSnapshot(v, o, scope)
}
