// A read-only integration example. Credentials come from the process environment.
// This program does not send messages, answers or attachment writes.
package main

import (
	"context"
	"fmt"
	wuying "github.com/aliyun/wuying-sdk-go"
	"github.com/aliyun/wuying-sdk-go/config"
	m "github.com/aliyun/wuying-sdk-go/model"
	"os"
	"path/filepath"
	"time"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
func run() error {
	path := os.Getenv("WUYING_DATA_PATH")
	if !filepath.IsAbs(path) {
		return fmt.Errorf("set WUYING_DATA_PATH to an absolute SDK-owned database path")
	}
	client, err := wuying.NewClient(wuying.ClientOptions{LoginToken: os.Getenv("WUYING_LOGIN_TOKEN"), SessionID: os.Getenv("WUYING_SESSION_ID"), EndUserID: os.Getenv("WUYING_END_USER_ID"), LoginRegionID: os.Getenv("WUYING_LOGIN_REGION_ID")}, &config.UserConfig{DataPath: path, Streaming: &config.StreamingConfig{Enabled: true}, Logger: config.DiscardLogger})
	if err != nil {
		return err
	}
	defer client.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	conversations, err := client.BuildConversationManager(ctx)
	if err != nil {
		return err
	}
	cid := os.Getenv("WUYING_CONVERSATION_ID")
	runtime := os.Getenv("WUYING_RUNTIME_ID")
	if cid == "" {
		return fmt.Errorf("set WUYING_CONVERSATION_ID; Runtime ID is optional for IM-only history")
	}
	// This path does not open the desktop's execution channel and works independently of its online state.
	q := m.ConversationReadQuery{ConversationID: cid, RuntimeID: runtime}
	binding, err := conversations.ResolveConversationRead(ctx, q)
	if err != nil {
		return err
	}
	history, err := conversations.ListConversationHistory(ctx, m.ConversationHistoryQuery{ConversationReadQuery: q, GroupID: binding.GroupID, Limit: 20})
	if err != nil {
		return err
	}
	fmt.Printf("history: messages=%d coverage=%s nextPage=%t\n", len(history.Items), history.Projection.Coverage, history.NextCursor != nil)
	if runtime != "" {
		ref := m.ConversationRef{RuntimeRef: m.RuntimeRef{RuntimeID: runtime}, ConversationID: cid}
		summary, err := conversations.GetConversation(ctx, ref, m.ReadOptions{Consistency:"refresh"})
		if err != nil {
			return err
		}
		fmt.Printf("summary: domain=%s state=%s\n", summary.Projection.ReadinessDomain, summary.Data.ExecutionState)
	}
	return nil
}
