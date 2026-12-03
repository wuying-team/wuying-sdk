// Run only against an authorized desktop. This example performs read operations.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	wuying "github.com/aliyun/wuying-sdk-go"
	"github.com/aliyun/wuying-sdk-go/config"
	m "github.com/aliyun/wuying-sdk-go/model"
	"os"
	"time"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
func run() error {
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	client, e := wuying.NewClient(wuying.ClientOptions{LoginToken: os.Getenv("WUYING_LOGIN_TOKEN"), SessionID: os.Getenv("WUYING_SESSION_ID"), EndUserID: os.Getenv("WUYING_END_USER_ID")}, &config.UserConfig{DataPath: os.Getenv("WUYING_DATA_PATH")})
	if e != nil {
		return e
	}
	defer client.Close()
	agents, e := client.BuildAgentManager(ctx)
	if e != nil {
		return e
	}
	conversations, e := client.BuildConversationManager(ctx)
	if e != nil {
		return e
	}
	resources, e := client.BuildAttachmentManager(ctx)
	if e != nil {
		return e
	}
	runtime := os.Getenv("WUYING_RUNTIME_ID")
	if runtime == "" {
		return fmt.Errorf("WUYING_RUNTIME_ID is required")
	}
	catalog, e := agents.ListAgents(ctx, m.RuntimeRef{RuntimeID: runtime})
	if e != nil {
		return e
	}
	fmt.Printf("agents=%d coverage=%s\n", len(catalog.Items), catalog.Projection.Coverage)
	groups, e := conversations.ListConversationGroups(ctx, m.ConversationGroupQuery{SidebarFilter: m.SidebarFilter{RuntimeID: runtime}, Dimension: "computer"})
	if e != nil {
		return e
	}
	fmt.Printf("groups=%d coverage=%s\n", len(groups.Items), groups.Projection.Coverage)
	if id := os.Getenv("WUYING_CONVERSATION_ID"); id != "" {
		ref := m.ConversationRef{RuntimeRef: m.RuntimeRef{RuntimeID: runtime}, ConversationID: id}
		executions, e := conversations.ListActiveExecutions(ctx, ref)
		if e != nil {
			return e
		}
		fmt.Printf("active=%d complete=%t\n", len(executions.Items), executions.Complete)
		composer, e := conversations.GetComposerCapabilities(ctx, m.ComposerQuery{ConversationRef: ref})
		if e != nil {
			return e
		}
		encoded, _ := json.Marshal(composer.Data.Capabilities)
		fmt.Printf("capabilities=%s\n", encoded)
	}
	if draft := os.Getenv("WUYING_DRAFT_ID"); draft != "" {
		snapshot, e := resources.ListDraftAttachments(ctx, m.DraftRef{RuntimeRef: m.RuntimeRef{RuntimeID: runtime}, DraftID: draft})
		if e != nil {
			return e
		}
		fmt.Printf("draftAttachments=%d remoteUpload=%t\n", len(snapshot.Items), snapshot.RemoteUpload.Supported)
	}
	return nil
}
