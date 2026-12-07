// The example performs real requests only when explicitly configured by its caller.
package main

import (
	"context"
	"fmt"
	wuying "github.com/aliyun/wuying-sdk-go"
	"github.com/aliyun/wuying-sdk-go/config"
	"github.com/aliyun/wuying-sdk-go/model"
	"io"
	"os"
	"time"
)

func run(ctx context.Context) error {
	code, runtime, agent := os.Getenv("WUYING_AUTH_CODE"), os.Getenv("WUYING_RUNTIME_ID"), os.Getenv("WUYING_AGENT_ID")
	if code == "" || runtime == "" || agent == "" {
		return fmt.Errorf("set WUYING_AUTH_CODE, WUYING_RUNTIME_ID and WUYING_AGENT_ID")
	}
	client, err := wuying.NewClient(wuying.ClientOptions{AuthCode: code}, &config.UserConfig{DataPath: os.Getenv("WUYING_SDK_DATA_PATH")})
	if err != nil {
		return err
	}
	defer client.Close()
	manager, err := client.BuildConversationManager(ctx)
	if err != nil {
		return err
	}
	ref, err := manager.CreateConversation(ctx, model.CreateRequest{RuntimeRef: model.RuntimeRef{RuntimeID: runtime}, Name: "Go SDK demo", Mode: "single", AgentID: agent})
	if err != nil {
		return err
	}
	stream := manager.SendMessageStream(ctx, model.SendRequest{ConversationRef: ref.ConversationRef, Text: "你好"})
	defer stream.Close()
	accepted, err := stream.Accepted(ctx)
	if err != nil {
		return err
	}
	fmt.Println("accepted turn", accepted.TurnID)
	for {
		update, err := stream.Next(ctx)
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		fmt.Println("update", update.Kind)
	}
	turn, err := stream.Result(ctx)
	if err != nil {
		return err
	}
	fmt.Println("terminal", turn.State)
	return nil
}
func main() {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	if err := run(ctx); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
