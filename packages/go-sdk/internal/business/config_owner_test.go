package business

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"testing"
)

// Reproduce the actual primary archive mismatch: the conversation already has
// the new desired model, while its coordinator metadata still has the old one.
func TestConfigModelProjectionUsesConversationModeOwner(t *testing.T) {
	cases := []struct{ name, role, own, member, memberRole, memberStatus, want string }{
		{"primary_stale_coordinator", "primary", "new/model", "old/model", "coordinator", "active", "new/model"},
		{"primary_absent_model_is_not_member_default", "primary", "", "old/model", "coordinator", "active", ""},
		{"group_active_coordinator", "group", "root/hint", "coordinator/model", "coordinator", "active", "coordinator/model"},
		{"group_removed_coordinator", "group", "root/hint", "old/model", "coordinator", "removed", "root/hint"},
		{"group_participant", "group", "root/hint", "other/model", "participant", "active", "root/hint"},
		{"child_is_not_config_owner", "child", "child/model", "old/model", "coordinator", "active", ""},
		{"delegated_is_not_config_owner", "child_delegated", "child/model", "old/model", "coordinator", "active", ""},
		{"internal_is_not_config_owner", "internal", "internal/model", "old/model", "coordinator", "active", ""},
		{"unknown_is_not_config_owner", "new-role", "unknown/model", "old/model", "coordinator", "active", ""},
		{"missing_role_is_not_config_owner", "", "unknown/model", "old/model", "coordinator", "active", ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			raw := []ArchivedRow{
				{Row: Row{ID: "360", Source: "store", DataType: "conversation", EntityKey: "root", RootConversationID: "root", Payload: configOwnerPayload(t, map[string]any{"conversation_id": "root", "root_conversation_id": "root", "conversation_role": tc.role, "model": tc.own, "permission_preset": "ask", "group_config_revision": "7", "status": "idle"})}},
				{Row: Row{ID: "357", Source: "store", DataType: "conversation_member", EntityKey: "member", RootConversationID: "root", Payload: configOwnerPayload(t, map[string]any{"conversation_id": "root", "root_conversation_id": "root", "member_id": "member", "role": tc.memberRole, "status": tc.memberStatus, "model": tc.member, "agent_identity_id": "agent"})}},
			}
			for _, reverse := range []bool{false, true} {
				rows := append([]ArchivedRow(nil), raw...)
				if reverse {
					rows[0], rows[1] = rows[1], rows[0]
				}
				view, err := Project("runtime", rows)
				if err != nil {
					t.Fatal(err)
				}
				config := view.Configs["root"]
				got := ""
				if config.Desired.ModelID != nil {
					got = *config.Desired.ModelID
				}
				if got != tc.want {
					t.Fatalf("role %q desired model %q, want owner model %q", tc.role, got, tc.want)
				}
				if tc.role == "primary" {
					sum := sha256.Sum256([]byte(tc.own + "\x00ask"))
					if config.WriteVersion != "cfg:"+hex.EncodeToString(sum[:]) {
						t.Fatal("primary write version no longer represents the same conversation owner")
					}
				}
				if tc.role == "group" && config.WriteVersion != "7" {
					t.Fatal("group aggregate write version changed")
				}
				if tc.role != "primary" && tc.role != "group" && len(view.Conversations) != 0 {
					t.Fatal("non-owner role became a public conversation")
				}
			}
		})
	}
}
func configOwnerPayload(t *testing.T, value map[string]any) string {
	t.Helper()
	value["op"] = "upsert"
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}
