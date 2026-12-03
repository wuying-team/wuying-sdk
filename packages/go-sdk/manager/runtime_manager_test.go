package manager

import (
	"context"
	m "github.com/aliyun/wuying-sdk-go/model"
	"reflect"
	"testing"
)

type runtimeFixture struct {
	servicePort
	projection m.Projection
}

func (f *runtimeFixture) Runtimes(context.Context) (m.Snapshot[[]m.Runtime], error) {
	return m.Snapshot[[]m.Runtime]{Data: []m.Runtime{{RuntimeRef: m.RuntimeRef{RuntimeID: "runtime"}}}, Projection: f.projection}, nil
}
func (f *runtimeFixture) Agents(context.Context, string) (m.Snapshot[[]m.Agent], error) {
	return m.Snapshot[[]m.Agent]{Projection: f.projection}, nil
}
func TestRuntimeManagerOwnsDirectory(t *testing.T) {
	s := &runtimeFixture{projection: m.Projection{Phase: "ready", Coverage: "partial", Generation: "g", ViewVersion: "1", StatusVersion: "1"}}
	r := &RuntimeManager{service: s}
	if _, ok := reflect.TypeOf(&RuntimeManager{}).MethodByName("ListAgentInstances"); ok {
		t.Fatal("provider list remains public")
	}
	ctx := context.Background()
	current, e := r.ListRuntimes(ctx)
	if e != nil || current.Items[0].RuntimeID != "runtime" {
		t.Fatal(current, e)
	}
	caps, e := r.GetHostCapabilities(ctx, m.RuntimeRef{RuntimeID: "runtime"})
	if e != nil || !reflect.DeepEqual(caps.Projection, s.projection) || caps.Data.WorkspaceQuery.Supported {
		t.Fatal(caps, e)
	}
	for _, name := range []string{"ListRuntimes", "SubscribeRuntimes", "GetHostCapabilities"} {
		if _, ok := reflect.TypeOf(&AgentManager{}).MethodByName(name); ok {
			t.Fatal("runtime method remains on AgentManager", name)
		}
		if _, ok := reflect.TypeOf(&RuntimeManager{}).MethodByName(name); !ok {
			t.Fatal("missing canonical runtime method", name)
		}
	}
}
