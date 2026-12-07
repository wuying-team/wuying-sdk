package model

type WyDrive struct {
	WyDriveID      string `json:"wyDriveId"`
	CreatedTime    string `json:"createdTime"`
	RegionID       string `json:"regionId"`
	Name           string `json:"name"`
	OwnerID        string `json:"ownerId"`
	TotalSize      int64  `json:"totalSize"`
	UsedSize       int64  `json:"usedSize"`
	Status         string `json:"status"`
	BotID          string `json:"botId"`
	BotIcon        string `json:"botIcon"`
	Deletable      bool   `json:"deletable"`
	EnableAutoSync bool   `json:"enableAutoSync"`
}
type WyDriveFile struct {
	FileID            string    `json:"fileId"`
	FileName          string    `json:"fileName"`
	Path              string    `json:"path"`
	FileType          string    `json:"fileType"`
	Size              int64     `json:"size"`
	Status            string    `json:"status"`
	FileFormatIconURL string    `json:"fileFormatIconUrl"`
	GmtCreate         string    `json:"gmtCreate"`
	GmtModified       string    `json:"gmtModified"`
	ETag              string    `json:"eTag"`
	ParentFileID      string    `json:"parentFileId"`
	ParentFileName    string    `json:"parentFileName"`
	SupportPreview    bool      `json:"supportPreview"`
	Creator           string    `json:"creator"`
	Tags              []FileTag `json:"tags"`
}
type FileTag struct {
	Value string `json:"value"`
	Desc  string `json:"desc"`
	Style string `json:"style"`
	Type  string `json:"type"`
}
type DownloadUrlInfo struct {
	URL        string `json:"url"`
	ExpireTime string `json:"expireTime"`
	FileName   string `json:"fileName"`
	Size       int64  `json:"size"`
}
type DescribeWyDrivesRequest struct {
	ProductType string `json:"productType,omitempty"`
	BotID       string `json:"botId,omitempty"`
}
type DescribeWyDriveFilesRequest struct {
	RegionID         string `json:"regionId"`
	WyDriveID        string `json:"wyDriveId,omitempty"`
	ParentFolderID   string `json:"parentFolderId,omitempty"`
	ParentFolderPath string `json:"parentFolderPath,omitempty"`
	FileNameFilter   string `json:"fileNameFilter,omitempty"`
	OrderType        string `json:"orderType,omitempty"`
	ProductType      string `json:"productType,omitempty"`
	JvsSessionID     string `json:"jvsSessionId,omitempty"`
}
type DeleteWyDriveFileRequest struct {
	RegionID         string `json:"regionId"`
	FileID           string `json:"fileId,omitempty"`
	FilePath         string `json:"filePath,omitempty"`
	WyDriveID        string `json:"wyDriveId,omitempty"`
	FileName         string `json:"fileName,omitempty"`
	ETag             string `json:"eTag,omitempty"`
	IsSyncDisk       *bool  `json:"isSyncDisk,omitempty"`
	ProductType      string `json:"productType,omitempty"`
	ParentFolderPath string `json:"parentFolderPath,omitempty"`
}
type GetDownloadUrlRequest struct {
	RegionID     string `json:"regionId"`
	FileID       string `json:"fileId,omitempty"`
	FilePath     string `json:"filePath,omitempty"`
	WyDriveID    string `json:"wyDriveId,omitempty"`
	EndpointType string `json:"endpointType,omitempty"`
	ProductType  string `json:"productType,omitempty"`
}
type KnowledgeSpace struct {
	SpaceID   string `json:"spaceId"`
	SpaceName string `json:"spaceName"`
	RegionID  string `json:"regionId"`
	WyDriveID string `json:"wyDriveId"`
}
type KnowledgeFile struct {
	ID            int64  `json:"id"`
	FileID        string `json:"fileId"`
	FileName      string `json:"fileName"`
	FileSize      int64  `json:"fileSize"`
	FileType      string `json:"fileType"`
	FileIconURL   string `json:"fileIconUrl"`
	FileMD5       string `json:"fileMd5"`
	CategoryID    string `json:"categoryId"`
	Status        string `json:"status"`
	FailReason    string `json:"failReason,omitempty"`
	BailianFileID string `json:"bailianFileId,omitempty"`
	GmtCreated    string `json:"gmtCreated"`
	GmtModified   string `json:"gmtModified"`
	GmtCompleted  string `json:"gmtCompleted,omitempty"`
}
type DownloadFileRef struct {
	FileID   string `json:"fileId"`
	FileName string `json:"fileName,omitempty"`
	FilePath string `json:"filePath,omitempty"`
}
type ListAgentKnowledgeSpacesRequest struct {
	AgentID   string `json:"agentId"`
	AgentType string `json:"agentType,omitempty"`
}
type ListKnowledgeFilesRequest struct {
	KnowledgeSpaceID string `json:"knowledgeSpaceId"`
	CategoryID       string `json:"categoryId,omitempty"`
	FileNameFilter   string `json:"fileNameFilter,omitempty"`
}
type DownloadKnowledgeFileResult struct {
	TaskID   string `json:"taskId"`
	FileID   string `json:"fileId"`
	FileName string `json:"fileName"`
	URL      string `json:"url"`
}

type DescribeWyDrivesResult struct {
	RequestID         string    `json:"requestId"`
	Drives            []WyDrive `json:"drives"`
	TotalSize         int64     `json:"totalSize"`
	UsedSize          int64     `json:"usedSize"`
	CapacityNotEnough bool      `json:"capacityNotEnough"`
}
type DescribeWyDriveFilesResult struct {
	RequestID  string        `json:"requestId"`
	Files      []WyDriveFile `json:"files"`
	TotalCount int64         `json:"totalCount"`
}
type ListKnowledgeFilesResult struct {
	RequestID  string          `json:"requestId"`
	Files      []KnowledgeFile `json:"files"`
	TotalCount int64           `json:"totalCount"`
	PageNumber int64           `json:"pageNumber"`
	PageSize   int64           `json:"pageSize"`
}
type DownloadKnowledgeFilesRequest struct {
	KnowledgeSpaceID string            `json:"knowledgeSpaceId"`
	Files            []DownloadFileRef `json:"files"`
	UUID             string            `json:"uuid,omitempty"`
}
