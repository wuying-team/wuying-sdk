package agmessage

import (
	"context"
	"testing"
)

// The broadcast API belongs to the existing unified client, not to a second
// publicly constructible relay client.
var _ interface {
	RelayBroadcastRequest(context.Context, RelayRequestOptions) (*RelayResponse, error)
	OnRelayBroadcastResponse(func(*RelayResponse)) (func(), error)
} = (*Client)(nil)

func TestBroadcastMethodsRequireConfiguredControlLink(t *testing.T) {
	var client Client
	if _, err := client.RelayBroadcastRequest(context.Background(), RelayRequestOptions{}); err == nil {
		t.Fatal("unconfigured relay broadcast request was accepted")
	}
	if _, err := client.OnRelayBroadcastResponse(func(*RelayResponse) {}); err == nil {
		t.Fatal("unconfigured relay broadcast observer was accepted")
	}
}
