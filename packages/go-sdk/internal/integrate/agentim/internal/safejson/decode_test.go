package safejson

import (
	"testing"
)

func TestCheckDepth(t *testing.T) {
	shallow := []byte(`{"a":{"b":[1,2,3]}}`)
	if err := CheckDepth(shallow, 10); err != nil {
		t.Errorf("shallow rejected: %v", err)
	}
	deep := []byte(`{"a":{"b":{"c":{"d":1}}}}`)
	if err := CheckDepth(deep, 3); err == nil {
		t.Error("deep document accepted")
	}
	// Braces inside strings never count.
	braces := []byte(`{"a":"{{{[[[","b":"\"{{"}`)
	if err := CheckDepth(braces, 2); err != nil {
		t.Errorf("string braces counted: %v", err)
	}
}

func TestUnmarshalNoPanic(t *testing.T) {
	var v map[string]any
	if err := Unmarshal([]byte(`{`), &v, 10); err == nil {
		t.Error("malformed JSON accepted")
	}
	if err := Unmarshal([]byte(`{"a":1}`), &v, 10); err != nil {
		t.Errorf("valid JSON rejected: %v", err)
	}
}

func TestValidObject(t *testing.T) {
	if !ValidObject([]byte(` {"a":1}`), 10) {
		t.Error("object not recognised")
	}
	if ValidObject([]byte(` 1`), 10) {
		t.Error("number accepted as object")
	}
	if ValidObject(nil, 10) {
		t.Error("nil accepted as object")
	}
}
