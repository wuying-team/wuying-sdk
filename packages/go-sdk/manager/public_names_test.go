package manager

import (
	"reflect"
	"strings"
	"testing"
)

func TestCanonicalPublicSubscriptionNames(t *testing.T) {
	for _, typ := range []reflect.Type{reflect.TypeOf((*AgentManager)(nil)), reflect.TypeOf((*ConversationManager)(nil)), reflect.TypeOf((*AttachmentManager)(nil)), reflect.TypeOf((*RuntimeManager)(nil))} {
		for i := 0; i < typ.NumMethod(); i++ {
			name := typ.Method(i).Name
			if strings.HasPrefix(name, "Observe") || strings.Contains(name, "Summary") {
				t.Fatal("obsolete public method", typ, name)
			}
		}
	}
	for _, name := range []string{"SubscribeMessages", "GetConversation"} {
		if _, ok := reflect.TypeOf((*ConversationManager)(nil)).MethodByName(name); !ok {
			t.Fatal("missing canonical method", name)
		}
	}
}

func TestLowLevelSynchronizationIsNotPublic(t *testing.T) {
	for _, name := range []string{"ListGroups", "ListGroupSyncStates", "SubscribeGroupSyncStates", "SyncGroup", "SyncConversation"} {
		if _, ok := reflect.TypeOf((*ConversationManager)(nil)).MethodByName(name); ok {
			t.Fatalf("internal synchronization exported: %s", name)
		}
	}
}

func TestReservedResourceDesignIsNotPublic(t *testing.T) {
	for _, name := range []string{"ListResources", "SubscribeResources", "GetConversationResources", "SetConversationResources", "SubscribeConversationResources"} {
		if _, ok := reflect.TypeOf((*AttachmentManager)(nil)).MethodByName(name); ok {
			t.Fatal("reserved resource API exported", name)
		}
	}
}

func TestOnlyUnifiedCommandReceiptsArePublic(t *testing.T) {
	for _, name := range []string{"GetMutation", "SubscribeMutation"} {
		if _, ok := reflect.TypeOf((*ConversationManager)(nil)).MethodByName(name); ok {
			t.Fatal("duplicate receipt API", name)
		}
	}
	for _, name := range []string{"GetCommandReceipt", "SubscribeCommandReceipt"} {
		if _, ok := reflect.TypeOf((*ConversationManager)(nil)).MethodByName(name); !ok {
			t.Fatal("missing unified receipt", name)
		}
	}
}

func TestAgentProductGroupingIsNotPublic(t *testing.T) {
	typ := reflect.TypeOf((*AgentManager)(nil))
	if _, ok := typ.MethodByName("ListAgentProducts"); ok {
		t.Fatal("product grouping exported")
	}
	if _, ok := typ.MethodByName("ListAgents"); !ok {
		t.Fatal("missing Agent directory")
	}
}

func TestStorageContextReadIsInternal(t *testing.T) {
	typ := reflect.TypeOf((*ConversationManager)(nil))
	if _, ok := typ.MethodByName("GetConversationStorageContext"); ok {
		t.Fatal("storage context read exported")
	}
	if _, ok := typ.MethodByName("PrepareConversationAttachmentTarget"); !ok {
		t.Fatal("attachment preparation removed")
	}
}

func TestUnusedRuntimeMetadataUpdateIsNotPublic(t *testing.T) {
	if _, ok := reflect.TypeOf((*RuntimeManager)(nil)).MethodByName("UpdateAgentInstance"); ok {
		t.Fatal("unused metadata update exported")
	}
}
