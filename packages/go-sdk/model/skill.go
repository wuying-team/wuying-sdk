package model

// SkillInfo represents detailed information about a skill.
type SkillInfo struct {
	SkillId        string     `json:"skill_id"`
	DefaultVersion string     `json:"default_version"`
	Slug           string     `json:"slug"`
	Description    string     `json:"description"`
	SkillName      string     `json:"skill_name"`
	DisplayName    string     `json:"display_name"`
	SkillIconUrl   string     `json:"skill_icon_url"`
	CategoryName   string     `json:"category_name"`
	Tags           []SkillTag `json:"tags"`
	SupportOSList  []SkillTag `json:"support_os_list"`
	SupplierType   string     `json:"supplier_type"`
	SourceMarket   string     `json:"source_market"`
}

// SkillTag represents a tag item in skill information.
type SkillTag struct {
	TagId    string `json:"tag_id"`
	TagValue string `json:"tag_value"`
	TagType  string `json:"tag_type,omitempty"`
}

// SkillItem represents a skill in a list response.
type SkillItem struct {
	SkillId        string     `json:"skill_id"`
	SkillName      string     `json:"skill_name"`
	Slug           string     `json:"slug"`
	SkillIconUrl   string     `json:"skill_icon_url"`
	DisplayName    string     `json:"display_name"`
	CategoryName   string     `json:"category_name"`
	Tags           []SkillTag `json:"tags"`
	SupportOSList  []SkillTag `json:"support_os_list"`
	DefaultVersion string     `json:"default_version"`
	Description    string     `json:"description"`
	SupplierType   string     `json:"supplier_type"`
	SourceMarket   string     `json:"source_market"`
	Enable         string     `json:"enable"`
}

// InstalledSkill represents an installed skill instance.
type InstalledSkill struct {
	SkillId         string     `json:"skill_id"`
	SkillName       string     `json:"skill_name"`
	Slug            string     `json:"slug"`
	Version         string     `json:"version"`
	DisplayName     string     `json:"display_name"`
	Description     string     `json:"description"`
	SkillSummary    string     `json:"skill_summary"`
	SkillIcon       string     `json:"skill_icon"`
	SkillIconUrl    string     `json:"skill_icon_url"`
	CategoryId      string     `json:"category_id"`
	CategoryName    string     `json:"category_name"`
	UserEnabled     bool       `json:"user_enabled"`
	AdminEnabled    bool       `json:"admin_enabled"`
	GmtInstalled    string     `json:"gmt_installed"`
	OperationStatus string     `json:"operation_status"`
	OperationType   string     `json:"operation_type"`
	SupplierType    string     `json:"supplier_type"`
	Author          string     `json:"author"`
	SourceMarket    string     `json:"source_market"`
	SourceLink      string     `json:"source_link"`
	GmtCreated      string     `json:"gmt_created"`
	Tags            []SkillTag `json:"tags"`
	SupportOSList   []SkillTag `json:"support_os_list"`
	TaskId          string     `json:"task_id"`
	AutoInstall     bool       `json:"auto_install"`
}

// SkillCategory represents a skill category.
type SkillCategory struct {
	CategoryId   string `json:"category_id"`
	CategoryName string `json:"category_name"`
}

// OperationTask represents an asynchronous skill operation task.
type OperationTask struct {
	TaskId          string `json:"task_id"`
	SkillId         string `json:"skill_id"`
	OperationType   string `json:"operation_type"`
	OperationStatus string `json:"operation_status"`
	ErrorMsg        string `json:"error_msg"`
	GmtComplete     string `json:"gmt_complete"`
	SkillName       string `json:"skill_name"`
}

// AgentAuthedSkill represents a skill authorized for an agent.
type AgentAuthedSkill struct {
	SkillId            string     `json:"skill_id"`
	AutoInstall        bool       `json:"auto_install"`
	Channel            string     `json:"channel"`
	SkillName          string     `json:"skill_name"`
	Slug               string     `json:"slug"`
	DisplayName        string     `json:"display_name"`
	Description        string     `json:"description"`
	SkillIcon          string     `json:"skill_icon"`
	SkillIconUrl       string     `json:"skill_icon_url"`
	SkillSummary       string     `json:"skill_summary"`
	CategoryId         string     `json:"category_id"`
	CategoryName       string     `json:"category_name"`
	CategoryIcon       string     `json:"category_icon"`
	SupplierType       string     `json:"supplier_type"`
	Author             string     `json:"author"`
	SourceMarket       string     `json:"source_market"`
	SourceLink         string     `json:"source_link"`
	GmtCreated         string     `json:"gmt_created"`
	Version            string     `json:"version"`
	AdminEnabled       bool       `json:"admin_enabled"`
	SupportOSList      []string   `json:"support_os_list"`
	IdentityResourceId string     `json:"identity_resource_id"`
	Installed          bool       `json:"installed"`
	UserEnabled        bool       `json:"user_enabled"`
	GmtInstalled       string     `json:"gmt_installed"`
	TaskId             string     `json:"task_id"`
	OperationStatus    string     `json:"operation_status"`
	OperationType      string     `json:"operation_type"`
	TriggerWords       []string   `json:"trigger_words"`
	Tags               []SkillTag `json:"tags"`
}

// ListAgentAuthedSkillsResult represents the result of ListAgentAuthedSkills.
type ListAgentAuthedSkillsResult struct {
	Skills     []*AgentAuthedSkill `json:"skills"`
	TotalCount int32               `json:"total_count"`
}

// EntOperationTask represents an operation task in EntInstall/EntUninstall response.
type EntOperationTask struct {
	SkillId string `json:"skill_id"`
	TaskId  string `json:"task_id"`
}

// EntInstallSkillsResult represents the result of EntInstallSkills.
type EntInstallSkillsResult struct {
	OperationTasks  []EntOperationTask `json:"operation_tasks"`
	SkippedSkillIds []string           `json:"skipped_skill_ids"`
}

// EntUninstallSkillsResult represents the result of EntUninstallSkills.
type EntUninstallSkillsResult struct {
	OperationTasks  []EntOperationTask `json:"operation_tasks"`
	SkippedSkillIds []string           `json:"skipped_skill_ids"`
}

// UninstallSkillInfo contains skill identification for uninstall operations.
type UninstallSkillInfo struct {
	SkillID   string `json:"skill_id"`
	SkillName string `json:"skill_name"`
}
