package manager

import (
	m "github.com/aliyun/wuying-sdk-go/model"
	"regexp"
	"strings"
)

var nativeAppID = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

func nativeAppConversation(c m.Conversation, r m.SidebarFilter) bool {
	for _, id := range r.AppConversationOnlyAgentIDs {
		if strings.EqualFold(strings.TrimSpace(id), strings.TrimSpace(c.AgentID)) {
			return nativeAppID.MatchString(c.ConversationID)
		}
	}
	return true
}

func nativeValidSidebar(r m.SidebarFilter) bool {
	if len(r.AppConversationOnlyAgentIDs) > 64 {
		return false
	}
	for _, id := range r.AppConversationOnlyAgentIDs {
		if len(id) > 256 || strings.TrimSpace(id) == "" || strings.ContainsAny(id, "\x00\r\n\t") {
			return false
		}
	}
	return true
}
