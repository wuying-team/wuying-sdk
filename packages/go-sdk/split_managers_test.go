package wuying

import (
	"context"
	"reflect"
	"testing"
)

func TestAttachmentAndWorkspaceManagersAreSeparate(t *testing.T) {
	c := testClient(t)
	ctx := context.Background()
	a, e := c.BuildAttachmentManager(ctx)
	if e != nil {
		t.Fatal(e)
	}
	w, e := c.BuildWorkspaceManager(ctx)
	if e != nil {
		t.Fatal(e)
	}
	if _, ok := reflect.TypeOf(c).MethodByName("BuildResourceManager"); ok {
		t.Fatal("legacy factory")
	}
	if _, ok := reflect.TypeOf(a).MethodByName("ListWorkspaces"); ok {
		t.Fatal("workspace on attachment owner")
	}
	if _, ok := reflect.TypeOf(w).MethodByName("StageAttachment"); ok {
		t.Fatal("attachment on workspace owner")
	}
	_ = c.Close()
	if _, e = c.BuildAttachmentManager(ctx); e == nil {
		t.Fatal("attachment builder after close")
	}
	if _, e = c.BuildWorkspaceManager(ctx); e == nil {
		t.Fatal("workspace builder after close")
	}
}
