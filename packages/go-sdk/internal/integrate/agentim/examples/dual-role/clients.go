// Package dualrole demonstrates two independently authenticated clients in one
// process. Stores and refreshing credentials are supplied by the application.
// This helper owns clients only, never the application's database handles.
package dualrole

import (
	"context"
	"errors"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
)

type Pair struct{ Human, Machine *agmessage.Client }

// New creates a human full receiver and a machine publisher/control receiver.
// humanStore and machineStore MUST be independently identity-scoped, including
// instance IDs, inbox, cursors and outbound records; sharing a SQLite handle is
// fine only if the store implementation enforces separate namespaces.
func New(gateway string, humanToken, machineToken agmessage.CredentialProvider,
	humanStore, machineStore agmessage.MessageStateStore,
	onHumanMessage agmessage.DurableHandler, onMachineRequest agmessage.RelayRequestHandler) (*Pair, error) {
	if onHumanMessage == nil || onMachineRequest == nil {
		return nil, errors.New("both application handlers are required by this example")
	}
	h := agmessage.DefaultConfig()
	h.GatewayAddr = gateway
	h.Role = agmessage.RoleHuman
	h.Store = humanStore
	m := agmessage.DefaultConfig()
	m.GatewayAddr = gateway
	m.Role = agmessage.RoleMachine
	m.ReceiveMode = agmessage.ReceivePublishOnly
	m.Store = machineStore
	human, err := agmessage.New(h, humanToken)
	if err != nil {
		return nil, err
	}
	machine, err := agmessage.New(m, machineToken)
	if err != nil {
		_ = human.Close()
		return nil, err
	}
	p := &Pair{Human: human, Machine: machine}
	if _, err = human.OnDurableMessage(onHumanMessage); err != nil {
		p.Close()
		return nil, err
	}
	if _, err = machine.OnRelayRequest(onMachineRequest); err != nil {
		p.Close()
		return nil, err
	}
	return p, nil
}

// Connect starts both independently. Failure does not close or change the
// other client's role. Inspect each link state to decide application readiness.
func (p *Pair) Connect(ctx context.Context) error {
	results := make(chan error, 2)
	go func() { results <- p.Human.Connect(ctx) }()
	go func() { results <- p.Machine.Connect(ctx) }()
	return errors.Join(<-results, <-results)
}

func (p *Pair) Close() {
	_ = p.Human.Close()
	_ = p.Machine.Close()
}
