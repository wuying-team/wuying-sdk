// Copyright © 2026 Alibaba Cloud. All rights reserved.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"testing"
)

// The runner matches machine lines by "action"; every emitted line must carry
// a stable action equal to the event alias, for every kind the client can
// print. A drift here makes every Go-driven scenario time out.
func TestEmitterLinesCarryStableAction(t *testing.T) {
	var buf bytes.Buffer
	out := &emitter{out: &buf}
	for _, kind := range []string{"connected", "disconnected", "closed", "error", "request", "message", "late_response", "sync", "async"} {
		out.event(kind, map[string]any{"k": "v"})
	}
	scanner := bufio.NewScanner(&buf)
	seen := map[string]bool{}
	for scanner.Scan() {
		var line map[string]any
		if err := json.Unmarshal(scanner.Bytes(), &line); err != nil {
			t.Fatalf("line is not JSON: %v", err)
		}
		action, ok := line["action"].(string)
		if !ok || action == "" {
			t.Fatalf("line lacks a stable action: %v", line)
		}
		if line["event"] != action {
			t.Fatalf("action/event diverged: %v", line)
		}
		seen[action] = true
	}
	for _, kind := range []string{"connected", "error", "request", "message", "late_response", "sync", "async"} {
		if !seen[kind] {
			t.Fatalf("no line emitted for kind %s", kind)
		}
	}
}

// A sync result must be consumable by the runner: action first, fields intact,
// data preserved as raw JSON.
func TestEmitterSyncResultShape(t *testing.T) {
	var buf bytes.Buffer
	out := &emitter{out: &buf}
	out.event("sync", map[string]any{"status": "completed", "data": json.RawMessage(`{"handledBy":"human-A"}`)})
	var line map[string]any
	if err := json.Unmarshal(bytes.TrimSpace(buf.Bytes()), &line); err != nil {
		t.Fatalf("line is not JSON: %v", err)
	}
	if line["action"] != "sync" || line["status"] != "completed" {
		t.Fatalf("unexpected line: %v", line)
	}
	data, ok := line["data"].(map[string]any)
	if !ok || data["handledBy"] != "human-A" {
		t.Fatalf("data did not survive as JSON: %v", line["data"])
	}
}
