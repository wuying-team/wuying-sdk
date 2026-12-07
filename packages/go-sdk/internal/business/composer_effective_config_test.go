package business

import (
	"context"
	"errors"
	m "github.com/aliyun/wuying-sdk-go/model"
	"testing"
)

// Exercise the real archived-conversation -> composer -> Gateway RPC -> typed
// configuration projection. The fake Gateway intentionally follows its public
// projectionOnly contract: durable projection reads omit provider sessionConfig.
func TestComposerReadsProviderEffectiveConfiguration(t *testing.T) {
	for _, selected := range []string{"wuying-ac/kimi-k2.5", "wuying-preset/Standard"} {
		t.Run(selected, func(t *testing.T) {
			s, target := webService(t)
			archiveRows(t, s, target, ArchivedRow{Row: conversationRow("1", "own"), Group: "g"})
			calls := []string{}
			projectionOnly := true
			rpc := func(method string, p any) (any, error) {
				calls = append(calls, method)
				q := obj(p)
				switch method {
				case "gateway.getSession":
					if q["conversationId"] != "root" {
						t.Fatal("wrong conversation")
					}
					projectionOnly = q["projectionOnly"] == true
					v := map[string]any{"conversation": map[string]any{"id": "root", "agentId": "primary"}}
					if !projectionOnly {
						v["sessionConfig"] = map[string]any{"model": selected, "runtime.permissionPreset": "ask"}
					}
					return v, nil
				case "gateway.listAgentModels":
					if q["agentId"] != "primary" {
						t.Fatal("wrong agent")
					}
					return map[string]any{"models": []any{map[string]any{"id": selected, "default": true}}}, nil
				case "gateway.listDraftAttachments":
					return map[string]any{"items": []any{}, "remoteUploadSupported": true}, nil
				default:
					t.Fatalf("unreviewed RPC %s", method)
					return nil, nil
				}
			}
			raw, e := s.composer(context.Background(), ref("runtime", "root"), map[string]any{}, rpc)
			if e != nil {
				t.Fatal(e)
			}
			out, ok := raw.(m.ComposerCapabilities)
			if !ok {
				t.Fatal("actual typed composer missing")
			}
			if projectionOnly {
				t.Fatal("composer read omitted effective provider configuration")
			}
			found := map[string]m.ComposerOption{}
			for _, option := range out.ConfigOptions {
				found[option.OptionID] = option
			}
			if found["model"].Value != selected || found["runtime.permissionPreset"].Value != "ask" {
				t.Fatalf("actual effective config not projected: %#v", out.ConfigOptions)
			}
			if len(found["model"].Options) != 0 {
				t.Fatal("model choices were invented instead of using separate model catalog")
			}
			if out.RuntimeID != "runtime" || out.ConversationID != "root" || out.AgentID != "primary" || len(calls) != 3 {
				t.Fatal("composer changed original scope or duplicated RPCs", out, calls)
			}
		})
	}
}
func TestComposerDoesNotInventConfigWhenProviderOmitsIt(t *testing.T) {
	s, target := webService(t)
	archiveRows(t, s, target, ArchivedRow{Row: conversationRow("1", "own"), Group: "g"})
	raw, e := s.composer(context.Background(), ref("runtime", "root"), nil, func(method string, p any) (any, error) {
		switch method {
		case "gateway.getSession":
			return map[string]any{"conversation": map[string]any{"id": "root", "agentId": "primary"}}, nil
		case "gateway.listAgentModels":
			return map[string]any{"models": []any{map[string]any{"id": "default", "default": true}}}, nil
		case "gateway.listDraftAttachments":
			return map[string]any{"items": []any{}, "remoteUploadSupported": false}, nil
		}
		t.Fatal(method)
		return nil, nil
	})
	if e != nil {
		t.Fatal(e)
	}
	if len(raw.(m.ComposerCapabilities).ConfigOptions) != 0 {
		t.Fatal("missing effective facts replaced with guessed/default model")
	}
}
func TestComposerPropagatesOriginalEffectiveReadFailureWithoutFurtherRPC(t *testing.T) {
	s, target := webService(t)
	archiveRows(t, s, target, ArchivedRow{Row: conversationRow("1", "own"), Group: "g"})
	original := m.NewBusinessError("FORBIDDEN", "not_started")
	calls := 0
	_, e := s.composer(context.Background(), ref("runtime", "root"), nil, func(method string, p any) (any, error) {
		calls++
		if method != "gateway.getSession" {
			t.Fatal("extra RPC after original error", method)
		}
		return nil, original
	})
	if !errors.Is(e, original) || calls != 1 {
		t.Fatal("original provider read failure was replaced or retried", e, calls)
	}
}
