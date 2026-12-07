package mobile

import "testing"

func TestSynchronizationMethodsAreNotInMobileRegistry(t *testing.T) {
	for _, name := range []string{"conversation.getConversationStorageContext", "resource.attachImGroupFile", "resource.getImGroupAttachmentOperation", "agent.listAgentProducts", "resource.listResources", "resource.subscribeResources", "resource.getConversationResources", "resource.setConversationResources", "resource.subscribeConversationResources", "conversation.getMutation", "conversation.subscribeMutation", "conversation.listGroups", "conversation.listGroupSyncStates", "conversation.subscribeGroupSyncStates", "conversation.syncConversation", "conversation.syncGroup"} {
		if mode, _, _ := methodPolicy(name); mode != "" {
			t.Fatalf("removed method accepted: %s", name)
		}
	}
}

func TestLegacyResourceManagerMethodsAreNotRegistered(t *testing.T) {
	for _, method := range []string{"attachCloudFile", "stageAttachment", "discardAttachment", "getAttachmentAccess", "stageDraftAttachment", "listDraftAttachments", "commitDraftAttachments", "discardDraftAttachments", "getDraftAttachmentPreview", "listWorkspaces", "createWorkspace"} {
		if mode, _, _ := methodPolicy("resource." + method); mode != "" {
			t.Fatalf("legacy resource method registered: %s", method)
		}
		prefix := "attachment."
		if method == "listWorkspaces" || method == "createWorkspace" {
			prefix = "workspace."
		}
		if mode, _, _ := methodPolicy(prefix + method); mode == "" {
			t.Fatalf("missing new manager method: %s", method)
		}
	}
}
