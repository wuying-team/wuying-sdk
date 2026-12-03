package main

import (
	"encoding/json"
	"reflect"
	"testing"
)

func TestNativeCloudWireAndEmbeddedReferences(t *testing.T) {
	type R struct {
		RuntimeID string `json:"runtimeId"`
	}
	type Q struct {
		R
		PageNumber int    `json:"page_number"`
		Seq        string `json:"seq"`
	}
	v, e := wireInput(map[string]any{"runtimeId": "r", "pageNumber": json.Number("1"), "seq": "18446744073709551615"}, reflect.TypeOf(Q{}), 0)
	if e != nil {
		t.Fatal(e)
	}
	raw, _ := json.Marshal(v)
	var q Q
	if json.Unmarshal(raw, &q) != nil || q.RuntimeID != "r" || q.PageNumber != 1 || q.Seq != "18446744073709551615" {
		t.Fatal(q)
	}
	out := wireValue(q).(map[string]any)
	if out["runtimeId"] != "r" || out["pageNumber"] != 1 || out["seq"] != q.Seq {
		t.Fatal(out)
	}
	if _, e = wireInput(map[string]any{"endpoint": "no"}, reflect.TypeOf(Q{}), 0); e == nil {
		t.Fatal("unknown field admitted")
	}
}
