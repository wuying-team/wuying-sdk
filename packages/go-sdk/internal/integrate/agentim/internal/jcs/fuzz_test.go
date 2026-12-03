package jcs

import (
	"bytes"
	"encoding/json"
	"strconv"
	"testing"
	"unicode/utf8"
)

func FuzzCanonicalize(f *testing.F) {
	for _, seed := range []string{
		`{"b":1,"a":[1,2.5,"x"]}`,
		`{"s":"\u20ac\u0007","n":-0.0}`,
		`{"n":1e-1000}`,
		`   {"t":[true,false,null]}  `,
		`{"a":1,"\u0061":2}`,
		`[{"nested":{"":1,"":2}}]`,
		`{"\ud800\udc00":1,"` + "\U00010000" + `":2}`,
		`"\ud800"`,
		`{"\udfff":0}`,
		`"\ud800\ud800"`,
		`"\udc00\ud800"`,
		`"\ud800\udc00\ufffd\\ud800"`,
		`+1`, `01`, `1.`, `[1,]`, `{"a":0,}`, `NaN`, `Infinity`, `1e9999`,
		"\"\xff\"",
		nestJSON(`0`, MaxDepth),
		nestJSON(`0`, MaxDepth+1),
	} {
		f.Add([]byte(seed))
	}
	f.Fuzz(func(t *testing.T, data []byte) {
		out, err := Canonicalize(data)
		if err != nil {
			if out != nil {
				t.Fatal("failed canonicalization returned bytes")
			}
			switch err.Error() {
			case "jcs: input exceeds size limit", "jcs: output exceeds size limit",
				"jcs: nesting exceeds depth limit", "jcs: invalid UTF-8", "jcs: invalid JSON",
				"jcs: duplicate object member", "jcs: unpaired surrogate", "jcs: invalid number":
				assertPrivateError(t, err, err.Error())
			default:
				t.Fatal("unexpected canonicalization error category")
			}
			return
		}
		if !json.Valid(data) || !utf8.Valid(data) {
			t.Fatal("canonicalization accepted invalid JSON/UTF-8")
		}
		if len(data) > MaxInputBytes || len(out) > MaxInputBytes {
			t.Fatal("canonicalization exceeded byte limits")
		}
		assertNoLoneSurrogates(t, data)
		dec := json.NewDecoder(bytes.NewReader(data))
		dec.UseNumber()
		assertUniqueObjectMembers(t, dec, 0)
		if !json.Valid(out) || !utf8.Valid(out) {
			t.Fatalf("canonical output is not valid JSON/UTF-8: %q", out)
		}
		again, err := Canonicalize(out)
		if err != nil {
			t.Fatalf("re-canonicalizing canonical output failed: %v (output %q)", err, out)
		}
		if !bytes.Equal(out, again) {
			t.Fatalf("canonicalization is not idempotent: %q -> %q", out, again)
		}
	})
}

func assertUniqueObjectMembers(t *testing.T, dec *json.Decoder, depth int) {
	t.Helper()
	token, err := dec.Token()
	if err != nil {
		t.Fatalf("standard JSON decoder rejected accepted input: %v", err)
	}
	delim, ok := token.(json.Delim)
	if !ok {
		return
	}
	depth++
	if depth > MaxDepth {
		t.Fatal("canonicalization accepted excessive depth")
	}
	seen := make(map[string]bool)
	for dec.More() {
		if delim == '{' {
			token, err := dec.Token()
			if err != nil {
				t.Fatal(err)
			}
			key := token.(string)
			if seen[key] {
				t.Fatal("canonicalization accepted duplicate decoded keys")
			}
			seen[key] = true
		}
		assertUniqueObjectMembers(t, dec, depth)
	}
	if _, err := dec.Token(); err != nil {
		t.Fatal(err)
	}
}

func assertNoLoneSurrogates(t *testing.T, data []byte) {
	t.Helper()
	// JSON validity is checked first; backslashes therefore always start escapes.
	for i := 0; i < len(data); i++ {
		if data[i] != '\\' {
			continue
		}
		i++
		if data[i] != 'u' {
			continue
		}
		unit, err := strconv.ParseUint(string(data[i+1:i+5]), 16, 16)
		if err != nil {
			t.Fatal(err)
		}
		i += 4
		if unit >= 0xdc00 && unit <= 0xdfff {
			t.Fatal("canonicalization accepted a lone low surrogate")
		}
		if unit < 0xd800 || unit > 0xdbff {
			continue
		}
		if i+6 >= len(data) || data[i+1] != '\\' || data[i+2] != 'u' {
			t.Fatal("canonicalization accepted a lone high surrogate")
		}
		low, err := strconv.ParseUint(string(data[i+3:i+7]), 16, 16)
		if err != nil || low < 0xdc00 || low > 0xdfff {
			t.Fatal("canonicalization accepted a mismatched surrogate")
		}
		i += 6
	}
}
