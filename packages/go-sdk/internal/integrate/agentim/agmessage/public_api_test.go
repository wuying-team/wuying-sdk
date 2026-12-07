package agmessage_test

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
)

// Compile the public contract from outside the agmessage package without
// importing its internal relay implementation.
type publicProvider struct{}

func (publicProvider) GetCredential(context.Context) (agmessage.Credential, error) {
	return agmessage.Credential{Token: "test-token"}, nil
}

var _ agmessage.CredentialProvider = publicProvider{}

func TestUnifiedPublicRelayTypes(t *testing.T) {
	req := agmessage.RelayRequestOptions{SendOptions: agmessage.RelaySendOptions{
		TargetUserID: "human-1", Data: json.RawMessage(`{"type":"control"}`),
	}}
	if req.TargetUserID != "human-1" {
		t.Fatal("unified relay request type is unusable")
	}
}
