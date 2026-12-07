// Command relay-client is a runnable human/desktop dual-role test client for the
// relay link. It is meant to be driven from a script or another test runner.
// Every line on stdout is one JSON object carrying the same value in "action"
// (the machine protocol a runner matches on) and "event" (human alias):
//
//	# serve side (no --target): answers inbound sync requests by echoing data
//	RELAY_IM_TOKEN=... go run ./internal/integrate/agentim/internal/relay/example --role desktop \
//	    --url ws://127.0.0.1:18088/relay/v1/ws
//
//	# caller side: sends one sync request and prints the machine-readable result
//	RELAY_IM_TOKEN=... go run ./internal/integrate/agentim/internal/relay/example --role human \
//	    --url ws://127.0.0.1:18088/relay/v1/ws --target agi-001 \
//	    --mode sync --data '{"action":"getStatus"}'
//
// Run these commands from the wuying-sdk-go module root.
//
// The credentials provider stub reads the IM token from an environment
// variable (--token-env, default RELAY_IM_TOKEN); the token is never printed
// and never placed anywhere but the hello frame.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/relay"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx); err != nil {
		panic(err)
	}
}

// envCredentialProvider is the接入方 stub: it returns one IM token snapshot
// read from the environment on every connection attempt.
type envCredentialProvider struct {
	userID        string
	platformID    int
	hasPlatformID bool
	tokenEnv      string
}

func (p *envCredentialProvider) GetCredential(ctx context.Context) (relay.Credential, error) {
	token := os.Getenv(p.tokenEnv)
	if token == "" {
		return relay.Credential{}, fmt.Errorf("environment variable %s is empty", p.tokenEnv)
	}
	credential := relay.Credential{UserID: p.userID, Token: token}
	if p.hasPlatformID {
		credential.PlatformID = p.platformID
		credential.HasPlatformID = true
	}
	return credential, nil
}

// emitter prints one machine-readable JSON object per line. Every line carries
// the same value in "action" (the machine protocol the runner matches on) and
// "event" (the human-readable alias), so scripts and logs never disagree. It
// never prints credentials.
type emitter struct {
	mu  sync.Mutex
	out io.Writer
}

func (e *emitter) event(kind string, fields map[string]any) {
	e.mu.Lock()
	defer e.mu.Unlock()
	out := e.out
	if out == nil {
		out = os.Stdout
	}
	record := map[string]any{"action": kind, "event": kind}
	for k, v := range fields {
		record[k] = v
	}
	data, err := json.Marshal(record)
	if err != nil {
		return
	}
	fmt.Fprintln(out, string(data))
}

func (e *emitter) rawData(data json.RawMessage) json.RawMessage {
	if data == nil {
		return json.RawMessage("null")
	}
	return data
}

func run(ctx context.Context) error {
	fs := flag.NewFlagSet("relay-client", flag.ContinueOnError)
	role := fs.String("role", "human", "peer kind: human or desktop")
	url := fs.String("url", "ws://127.0.0.1:18088/relay/v1/ws", "relay WebSocket URL")
	target := fs.String("target", "", "peer user id to call; empty runs as a serving peer")
	mode := fs.String("mode", "sync", "sync (request) or async (send)")
	data := fs.String("data", `{"ping":true}`, "business data as JSON")
	userID := fs.String("user-id", os.Getenv("RELAY_IM_USER_ID"), "IM user id (or RELAY_IM_USER_ID)")
	platformID := fs.Int("platform-id", -1, "optional legacy platform declaration checked against the token")
	tokenEnv := fs.String("token-env", "RELAY_IM_TOKEN", "environment variable holding the IM token")
	timeoutMs := fs.Int("timeout-ms", 30000, "sync timeout in milliseconds")
	connectTimeout := fs.Duration("connect-timeout", 10*time.Second, "bound for the connect process; 0 waits for ctx")
	serveFor := fs.Duration("serve-for", 0, "serve mode duration; 0 serves until interrupted")
	// A slow handler is what lets the runner observe cancel and timeout behaviour
	// on a delivery that is genuinely still running.
	handlerDelayMs := fs.Int("handler-delay-ms", 0, "delay before answering an inbound sync request, in milliseconds")
	// The example defaults to the documented local test listener; the SDK
	// option itself defaults to false.
	allowInsecure := fs.Bool("allow-insecure-loopback", true, "allow ws:// on loopback (local testing)")
	if err := fs.Parse(os.Args[1:]); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}

	peerKind := relay.PeerKind(*role)
	if peerKind != relay.PeerKindHuman && peerKind != relay.PeerKindDesktop {
		return fmt.Errorf("--role must be human or desktop, got %q", *role)
	}
	if *platformID < -1 {
		return errors.New("--platform-id must be non-negative when supplied")
	}
	payload := json.RawMessage(*data)
	if len(payload) == 0 || !json.Valid(payload) {
		return fmt.Errorf("--data must be valid JSON")
	}

	out := &emitter{}
	client, err := relay.New(relay.Config{
		URL:                   *url,
		PeerKind:              peerKind,
		ClientInstanceID:      "",
		AcceptTimeout:         10 * time.Second,
		HandlerConcurrency:    8,
		AllowInsecureLoopback: *allowInsecure,
	}, &envCredentialProvider{userID: *userID, platformID: *platformID, hasPlatformID: *platformID >= 0, tokenEnv: *tokenEnv})
	if err != nil {
		return err
	}
	defer func() { _ = client.Close() }()

	client.OnConnectionState(func(state relay.ConnectionState) {
		switch state {
		case relay.StateConnected:
			out.event("connected", map[string]any{
				"userId": client.UserID(), "peerKind": string(peerKind),
				"clientInstanceId": client.ClientInstanceID(),
			})
		case relay.StateReconnecting:
			out.event("disconnected", map[string]any{"state": string(state)})
		case relay.StateClosed:
			out.event("closed", nil)
		}
	})
	client.OnError(func(err error) {
		out.event("error", map[string]any{"message": err.Error()})
	})
	client.OnLateResponse(func(resp *relay.Response) {
		out.event("late_response", map[string]any{
			"requestId": resp.RequestID, "groupId": resp.GroupID,
			"status": string(resp.Status), "data": out.rawData(resp.Data),
		})
	})

	// The serving side answers inbound requests by echoing the data back and
	// reports inbound async messages.
	handlerDelay := time.Duration(*handlerDelayMs) * time.Millisecond
	if _, err := client.OnRequest(func(ctx context.Context, req relay.RelayRequest) (json.RawMessage, error) {
		if handlerDelay > 0 {
			// Honour the delay cooperatively: a cancel signal must be able to stop
			// the wait, otherwise cancel scenarios cannot observe a stop.
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(handlerDelay):
			}
		}
		out.event("request", map[string]any{
			"requestId": req.RequestID, "senderUserId": req.SenderUserID,
			"groupId": req.GroupID, "deliveryId": req.DeliveryID,
			"mode": string(req.Mode), "data": out.rawData(req.Data),
		})
		return out.rawData(req.Data), nil
	}); err != nil {
		return err
	}
	if _, err := client.OnMessage(func(ctx context.Context, msg relay.RelayMessage) error {
		out.event("message", map[string]any{
			"requestId": msg.RequestID, "senderUserId": msg.SenderUserID,
			"groupId": msg.GroupID, "deliveryId": msg.DeliveryID,
			"data": out.rawData(msg.Data),
		})
		return nil
	}); err != nil {
		return err
	}

	connectCtx := ctx
	if *connectTimeout > 0 {
		var cancel context.CancelFunc
		connectCtx, cancel = context.WithTimeout(ctx, *connectTimeout)
		defer cancel()
	}
	if err := client.Connect(connectCtx); err != nil {
		return err
	}

	if *target == "" {
		return serve(ctx, client, out, *serveFor, time.Duration(*handlerDelayMs)*time.Millisecond)
	}
	return callOnce(ctx, client, out, *target, *mode, payload, time.Duration(*timeoutMs)*time.Millisecond)
}

func serve(ctx context.Context, client *relay.Client, out *emitter, limit, handlerDelay time.Duration) error {
	if limit <= 0 {
		<-ctx.Done()
		return nil
	}
	timer := time.NewTimer(limit)
	defer timer.Stop()
	select {
	case <-ctx.Done():
	case <-timer.C:
	}
	return nil
}

func callOnce(ctx context.Context, client *relay.Client, out *emitter, target, mode string, data json.RawMessage, timeout time.Duration) error {
	switch mode {
	case "async":
		receipt, err := client.Send(ctx, relay.SendOptions{
			TargetUserID: target,
			Data:         data,
		})
		if err != nil {
			return err
		}
		out.event("async", map[string]any{
			"requestId": receipt.RequestID, "groupId": receipt.GroupID,
			"acceptance": string(receipt.Acceptance), "acceptedAt": receipt.AcceptedAt,
			"dedupExpiresAt": receipt.DedupExpiresAt, "persisted": receipt.Persisted,
		})
		return nil
	case "sync":
		resp, err := client.Request(ctx, relay.RequestOptions{
			SendOptions: relay.SendOptions{TargetUserID: target, Data: data},
			Timeout:     timeout,
		})
		if err != nil {
			return err
		}
		out.event("sync", map[string]any{
			"requestId": resp.RequestID, "groupId": resp.GroupID,
			"senderUserId": resp.SenderUserID, "status": string(resp.Status),
			"persisted": resp.Persisted, "data": out.rawData(resp.Data),
		})
		return nil
	default:
		return fmt.Errorf("--mode must be sync or async, got %q", mode)
	}
}
