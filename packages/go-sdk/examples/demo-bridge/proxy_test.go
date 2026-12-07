package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"nhooyr.io/websocket"
)

// Opt-in cross-runtime test: real browser-origin proxy -> Go process -> SDK -> fixture cloud.
func TestNodeProxyEndToEnd(t *testing.T) {
	node := os.Getenv("WUYING_DEMO_NODE")
	if node == "" {
		t.Skip("set WUYING_DEMO_NODE to enable the real Node/Go proxy integration")
	}
	var requestCount atomic.Int32
	cloud := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		requestCount.Add(1)
		if r.Form.Get("Action") != "AnonymousDescribeCreditPackageAgents" || r.Form.Get("FillAgent") != "true" || r.Form.Get("LoginToken") != "fixture-token" {
			t.Error("unexpected cloud request")
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"Agents":[{"AgentId":"agent","UsedCredit":"1","TotalCredit":"2"}]}`))
	}))
	defer cloud.Close()
	probe, e := net.Listen("tcp", "127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	port := probe.Addr().(*net.TCPAddr).Port
	_ = probe.Close()
	origin := "http://127.0.0.1:" + fmt.Sprint(port)
	serverFile, e := filepath.Abs("../../../js-sdk/examples/multi-agent-workflow-v3/server.mjs")
	if e != nil {
		t.Fatal(e)
	}
	script := `const {createDemoServer}=await import(process.env.DEMO_SERVER_MODULE); const server=createDemoServer({port:Number(process.env.DEMO_PROXY_PORT),goBridge:true,goBridgeOptions:{cloudEndpoint:process.env.DEMO_CLOUD_ENDPOINT}}); server.listen(Number(process.env.DEMO_PROXY_PORT),'127.0.0.1',()=>console.log('ready')); process.once('SIGTERM',()=>{server.closeGoBridge();server.close()});`
	cmd := exec.Command(node, "--input-type=module", "-e", script)
	cmd.Env = append(os.Environ(), "DEMO_SERVER_MODULE=file://"+serverFile, "DEMO_PROXY_PORT="+fmt.Sprint(port), "DEMO_CLOUD_ENDPOINT="+cloud.URL)
	stdout, e := cmd.StdoutPipe()
	if e != nil {
		t.Fatal(e)
	}
	if e = cmd.Start(); e != nil {
		t.Fatal(e)
	}
	exited := make(chan error, 1)
	go func() { exited <- cmd.Wait() }()
	t.Cleanup(func() {
		_ = cmd.Process.Signal(syscall.SIGTERM)
		select {
		case <-exited:
		case <-time.After(3 * time.Second):
			_ = cmd.Process.Kill()
			<-exited
		}
	})
	ready := make(chan string, 1)
	go func() { line, _ := bufio.NewReader(stdout).ReadString('\n'); ready <- line }()
	select {
	case line := <-ready:
		if strings.TrimSpace(line) != "ready" {
			t.Fatal("Node proxy startup failed")
		}
	case <-time.After(10 * time.Second):
		t.Fatal("Node startup timed out")
	}
	address := "ws" + strings.TrimPrefix(origin, "http") + "/examples/multi-agent-workflow-v3/api/go/ws"
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	c, _, e := websocket.Dial(ctx, address, &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {origin}, "Sec-Fetch-Site": {"same-origin"}}})
	if e != nil {
		t.Fatal(e)
	}
	defer c.Close(websocket.StatusNormalClosure, "done")
	write(t, c, map[string]any{"type": "init", "id": "init", "config": map[string]string{"loginToken": "fixture-token", "sessionId": "fixture-session", "endUserId": "fixture-user"}})
	initialized := read(t, c)
	if initialized["type"] != "ready" {
		t.Fatal(initialized)
	}
	write(t, c, map[string]any{"type": "start", "id": "credit", "method": "credit.describeCreditPackageAgents", "envelope": map[string]any{"request": map[string]any{"agentType": "desktop", "agentIds": []string{"agent"}}}})
	event := eventFor(t, c, "credit")
	if event["error"] != nil {
		t.Fatal(event)
	}
	encoded, _ := json.Marshal(event)
	if strings.Contains(string(encoded), "fixture-token") {
		t.Fatal("credential leaked")
	}
	page, ok := event["data"].(map[string]any)
	if !ok {
		t.Fatal("credit list did not return a page", event)
	}
	items, ok := page["items"].([]any)
	if !ok || len(items) != 1 || items[0].(map[string]any)["agentId"] != "agent" || page["nextCursor"] != nil || requestCount.Load() != 1 {
		t.Fatal("Go SDK did not execute cloud operation", event)
	}
	for n := 0; n < 3; n++ {
		peer, _, err := websocket.Dial(ctx, address, &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {origin}}})
		if err != nil {
			t.Fatal(err)
		}
		defer peer.Close(websocket.StatusNormalClosure, "done")
	}
	excess, response, err := websocket.Dial(ctx, address, &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {origin}}})
	if err == nil {
		_ = excess.Close(websocket.StatusNormalClosure, "test")
		t.Fatal("Node proxy did not limit browser connections")
	}
	if response == nil || response.StatusCode != 503 {
		t.Fatal("proxy capacity not rejected before upstream", response)
	}

}
