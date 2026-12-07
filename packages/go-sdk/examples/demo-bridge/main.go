// demo-bridge is a loopback-only development host for the public Go mobile wire.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

func main() {
	listen := flag.String("listen", "127.0.0.1:0", "loopback address")
	origin := flag.String("origin", "http://127.0.0.1:3013", "exact Demo origin")
	manifest := flag.String("manifest", "mobile/api.json", "generated SDK manifest")
	dataDir := flag.String("data-dir", "", "private test data directory")
	cloudEndpoint := flag.String("cloud-endpoint", "", "trusted cloud endpoint override for local fixture tests")
	flag.Parse()
	host, _, err := net.SplitHostPort(*listen)
	u, parseErr := url.Parse(*origin)
	token := os.Getenv("WUYING_DEMO_BRIDGE_TOKEN")
	if err != nil || host != "127.0.0.1" || parseErr != nil || u.Scheme != "http" || u.Hostname() != "127.0.0.1" || u.Port() == "" || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || u.User != nil || len(token) < 32 {
		fail()
	}
	raw, err := os.ReadFile(*manifest)
	if err != nil {
		fail()
	}
	var api apiManifest
	if json.Unmarshal(raw, &api) != nil || api.SchemaVersion != 1 || len(api.Methods) == 0 {
		fail()
	}
	if *dataDir == "" {
		cache, e := os.UserCacheDir()
		if e != nil {
			fail()
		}
		*dataDir = filepath.Join(cache, "wuying-sdk", "demo-bridge")
	}
	handler, err := newBridge(*origin, token, *dataDir, json.RawMessage(raw), *cloudEndpoint)
	if err != nil {
		fail()
	}
	listener, err := net.Listen("tcp", *listen)
	if err != nil {
		fail()
	}
	server := &http.Server{Handler: handler, ReadHeaderTimeout: 5 * time.Second, MaxHeaderBytes: 8192}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		<-ctx.Done()
		handler.close()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdown)
	}()
	// Ready metadata only. Credentials, request payloads and the proxy secret never enter logs.
	_ = json.NewEncoder(os.Stdout).Encode(map[string]string{"url": "http://" + listener.Addr().String(), "protocol": "wuying-demo-go-v1"})
	if e := server.Serve(listener); e != nil && e != http.ErrServerClosed {
		fail()
	}
}
func fail() {
	fmt.Fprintln(os.Stderr, "Go Demo bridge failed; check local build/configuration")
	os.Exit(1)
}

// The manifest comes from the same SDK source tree used by the Demo launcher.
// SDK Start remains the compiled method/parameter authority.
type apiManifest struct {
	SchemaVersion int `json:"schemaVersion"`
	Methods       []struct {
		Name string `json:"name"`
	} `json:"methods"`
}

func validID(id string) bool {
	return len(id) > 0 && len(id) <= 128 && !strings.ContainsAny(id, "\r\n\x00")
}
