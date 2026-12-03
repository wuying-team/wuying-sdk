package jcs

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestCanonicalizeBasic(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{`{"b":1,"a":2}`, `{"a":2,"b":1}`},
		{`{"x":1.0}`, `{"x":1}`},
		{`{"x":-0}`, `{"x":0}`},
		{`{"x":2e-3}`, `{"x":0.002}`},
		{`{"x":1E30}`, `{"x":1e+30}`},
		{`{"x":0.000000000000000000000000001}`, `{"x":1e-27}`},
		{`{"s":"a\"b\\c\/d"}`, `{"s":"a\"b\\c/d"}`},
		{`{"s":"\u20ac"}`, `{"s":"€"}`},
		{`{"s":"\u0007"}`, `{"s":"\u0007"}`},
		{`[3,1,2]`, `[3,1,2]`},
		{`[ ]`, `[]`},
		{`{ }`, `{}`},
		{`{"a":{"z":1,"y":[true,false,null]}}`, `{"a":{"y":[true,false,null],"z":1}}`},
	}
	for _, tc := range cases {
		got, err := Canonicalize([]byte(tc.in))
		if err != nil {
			t.Errorf("Canonicalize(%s) error: %v", tc.in, err)
			continue
		}
		if string(got) != tc.want {
			t.Errorf("Canonicalize(%s) = %s, want %s", tc.in, got, tc.want)
		}
	}
}

// RFC 8785 test asset (numbers).
func TestCanonicalizeRFC8785Numbers(t *testing.T) {
	in := `{"numbers":[333333333.33333329,1E30,4.50,2e-3,0.000000000000000000000000001]}`
	want := `{"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27]}`
	got, err := Canonicalize([]byte(in))
	if err != nil {
		t.Fatalf("Canonicalize error: %v", err)
	}
	if string(got) != want {
		t.Errorf("got %s, want %s", got, want)
	}
}

func TestCanonicalizeRejectsBadInput(t *testing.T) {
	bad := []string{
		``,
		`{`,
		`{"a":}`,
		`{"a":1} trailing`,
		`{"a":NaN}`,
		`"unterminated`,
	}
	for _, in := range bad {
		if _, err := Canonicalize([]byte(in)); err == nil {
			t.Errorf("Canonicalize(%q) succeeded, want error", in)
		}
	}
}

func TestHashString(t *testing.T) {
	// SHA-256 of {} is a well-known constant; verifies the wire rendering.
	got, err := HashString([]byte(`{ }`))
	if err != nil {
		t.Fatalf("HashString error: %v", err)
	}
	const want = "sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a"
	if got != want {
		t.Errorf("HashString({}) = %s, want %s", got, want)
	}
}

func TestCanonicalizeRFC8785AppendixB(t *testing.T) {
	cases := []struct {
		bits uint64
		want string
	}{
		{0x0000000000000000, "0"},
		{0x8000000000000000, "0"},
		{0x0000000000000001, "5e-324"},
		{0x8000000000000001, "-5e-324"},
		{0x7fefffffffffffff, "1.7976931348623157e+308"},
		{0xffefffffffffffff, "-1.7976931348623157e+308"},
		{0x4340000000000000, "9007199254740992"},
		{0xc340000000000000, "-9007199254740992"},
		{0x4430000000000000, "295147905179352830000"},
		{0x44b52d02c7e14af5, "9.999999999999997e+22"},
		{0x44b52d02c7e14af6, "1e+23"},
		{0x44b52d02c7e14af7, "1.0000000000000001e+23"},
		{0x444b1ae4d6e2ef4e, "999999999999999700000"},
		{0x444b1ae4d6e2ef4f, "999999999999999900000"},
		{0x444b1ae4d6e2ef50, "1e+21"},
		{0x3eb0c6f7a0b5ed8c, "9.999999999999997e-7"},
		{0x3eb0c6f7a0b5ed8d, "0.000001"},
		{0x41b3de4355555553, "333333333.3333332"},
		{0x41b3de4355555554, "333333333.33333325"},
		{0x41b3de4355555555, "333333333.3333333"},
		{0x41b3de4355555556, "333333333.3333334"},
		{0x41b3de4355555557, "333333333.33333343"},
		{0xbecbf647612f3696, "-0.0000033333333333333333"},
		{0x43143ff3c1cb0959, "1424953923781206.2"},
	}
	for _, tc := range cases {
		t.Run(fmt.Sprintf("%016x", tc.bits), func(t *testing.T) {
			n := math.Float64frombits(tc.bits)
			got, err := FormatES6Number(n)
			if err != nil || got != tc.want {
				t.Fatalf("FormatES6Number = %q, %v; want %q", got, err, tc.want)
			}
			assertCanonical(t, strconv.FormatFloat(n, 'g', -1, 64), tc.want)
		})
	}
	for _, n := range []float64{math.NaN(), math.Inf(1), math.Inf(-1)} {
		out, err := FormatES6Number(n)
		if out != "" || err == nil {
			t.Fatalf("non-finite number accepted: %q, %v", out, err)
		}
		assertPrivateError(t, err, "jcs: NaN and Infinity are not allowed")
	}
	assertCanonical(t, `9007199254740993`, `9007199254740992`)
	assertCanonical(t, `[1e-1000,-1e-1000,1e20,1e21,1e-6,1e-7]`, `[0,0,100000000000000000000,1e+21,0.000001,1e-7]`)
}

func TestCanonicalizeUTF16Ordering(t *testing.T) {
	assertCanonical(t,
		`{"\u20ac":1,"\r":2,"\ufb33":3,"1":4,"\ud83d\ude00":5,"\u0080":6,"\u00f6":7}`,
		"{\"\\r\":2,\"1\":4,\"\u0080\":6,\"ö\":7,\"€\":1,\"\U0001f600\":5,\"דּ\":3}")
	assertCanonical(t,
		`{"\ue000":0,"\udbff\udfff":1,"\ud800\udc01":2,"\ud800\udc00x":3,"\ud800\udc00":4,"\ud7ff":5,"":6}`,
		"{\"\":6,\"\ud7ff\":5,\"\U00010000\":4,\"\U00010000x\":3,\"\U00010001\":2,\"\U0010ffff\":1,\"\ue000\":0}")
	prefix := strings.Repeat("long-prefix-", 1024)
	assertCanonical(t,
		`{"`+prefix+`\ue000":0,"`+prefix+`\ud800\udc00":1,"`+prefix+`":2}`,
		`{"`+prefix+`":2,"`+prefix+"\U00010000\":1,\""+prefix+"\ue000\":0}")
	assertCanonical(t, `[{"x":1},{"x":2}, {"x":{"x":3}}]`, `[{"x":1},{"x":2},{"x":{"x":3}}]`)
	assertCanonical(t, `{"é":1,"e\u0301":2}`, "{\"e\u0301\":2,\"é\":1}")
	assertCanonical(t, `"\ud800\udc00\uDBFF\uDFFF\ufffd\\ud800"`, "\"\U00010000\U0010ffff\ufffd\\\\ud800\"")
}

func TestCanonicalizeDuplicateDecodedKeys(t *testing.T) {
	cases := []string{
		`{"secret-key":1,"secret-key":2}`,
		`{"secret-key":1,"\u0073ecret-key":2}`,
		`{"\u0061":1,"a":2}`,
		`{"":1,"":2}`,
		`{"a/b":1,"a\/b":2}`,
		`{"\n":1,"\u000a":2}`,
		`{"\\":1,"\u005c":2}`,
		`{"\ud800\udc00":1,"` + "\U00010000" + `":2}`,
		`[{"outer":{"a":1,"a":2}}]`,
	}
	for i, raw := range cases {
		t.Run(strconv.Itoa(i), func(t *testing.T) {
			assertRejected(t, []byte(raw), "jcs: duplicate object member")
		})
	}
	for depth := 0; depth < MaxDepth; depth++ {
		raw := nestJSON(`{"a":1,"\u0061":2}`, depth)
		assertRejected(t, []byte(raw), "jcs: duplicate object member")
	}
}

func TestCanonicalizeStrictValidationAndPrivacy(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		want string
	}{
		{"empty", ``, "jcs: invalid JSON"},
		{"plus", `+1`, "jcs: invalid JSON"},
		{"leading-zero", `01`, "jcs: invalid JSON"},
		{"negative-leading-zero", `-01`, "jcs: invalid JSON"},
		{"leading-point", `.1`, "jcs: invalid JSON"},
		{"trailing-point", `1.`, "jcs: invalid JSON"},
		{"missing-exponent", `1e+`, "jcs: invalid JSON"},
		{"hex-number", `0x10`, "jcs: invalid JSON"},
		{"array-comma", `[1,]`, "jcs: invalid JSON"},
		{"object-comma", `{"secret-key":1,}`, "jcs: invalid JSON"},
		{"missing-comma", `[1 2]`, "jcs: invalid JSON"},
		{"trailing-value", `null true`, "jcs: invalid JSON"},
		{"sensitive-token", `secret-token`, "jcs: invalid JSON"},
		{"sensitive-escape", `"secret-payload\q"`, "jcs: invalid JSON"},
		{"bad-unicode-hex", `"\uZZZZ"`, "jcs: invalid JSON"},
		{"truncated-unicode", `"\u123"`, "jcs: invalid JSON"},
		{"control", "\"secret-payload\x01\"", "jcs: invalid JSON"},
		{"NaN", `{"n":NaN}`, "jcs: invalid JSON"},
		{"Inf", `Inf`, "jcs: invalid JSON"},
		{"Infinity", `-Infinity`, "jcs: invalid JSON"},
		{"overflow", `12345678987654321e9999`, "jcs: invalid number"},
		{"negative-overflow", `-1e309`, "jcs: invalid number"},
		{"max-overflow", `1.7976931348623159e308`, "jcs: invalid number"},
		{"invalid-utf8", "\"secret-payload\xff\"", "jcs: invalid UTF-8"},
		{"invalid-key-utf8", "{\"\xc0\xaf\":0}", "jcs: invalid UTF-8"},
		{"utf8-surrogate", "\"\xed\xa0\x80\"", "jcs: invalid UTF-8"},
		{"utf8-out-of-range", "\"\xf4\x90\x80\x80\"", "jcs: invalid UTF-8"},
		{"high-surrogate", `"secret-payload\ud800"`, "jcs: unpaired surrogate"},
		{"low-surrogate", `"\udfff"`, "jcs: unpaired surrogate"},
		{"high-high", `"\ud800\udbff"`, "jcs: unpaired surrogate"},
		{"low-high", `"\udc00\ud800"`, "jcs: unpaired surrogate"},
		{"high-bmp", `"\ud800\u1234"`, "jcs: unpaired surrogate"},
		{"high-text", `"\ud800secret-payload"`, "jcs: unpaired surrogate"},
		{"high-escape", `"\ud800\n"`, "jcs: unpaired surrogate"},
		{"nested-surrogate", `[{"x":["\ud800"]}]`, "jcs: unpaired surrogate"},
		{"key-surrogate", `{"\ud800":1}`, "jcs: unpaired surrogate"},
		{"pair-then-lone", `"\ud800\udc00\ud800"`, "jcs: unpaired surrogate"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			assertRejected(t, []byte(tc.raw), tc.want)
		})
	}
}

func TestCanonicalizeLimits(t *testing.T) {
	if MaxInputBytes != 8<<20 || MaxDepth != 64 {
		t.Fatal("facade resource limits changed")
	}
	for _, depth := range []int{MaxDepth - 1, MaxDepth} {
		raw := nestJSON(`"brackets [{}] and escaped quote \" and slash \\"`, depth)
		assertCanonical(t, raw, raw)
	}
	for _, raw := range []string{
		nestJSON(`0`, MaxDepth+1),
		strings.Repeat("[", MaxDepth+1) + `0` + strings.Repeat("]", MaxDepth+1),
		strings.Repeat(`{"x":`, MaxDepth+1) + `0` + strings.Repeat("}", MaxDepth+1),
		strings.Repeat("[", 100000),
	} {
		assertRejected(t, []byte(raw), "jcs: nesting exceeds depth limit")
	}
	raw := []byte(`"` + strings.Repeat("x", MaxInputBytes-2) + `"`)
	out, err := Canonicalize(raw)
	if err != nil || !bytes.Equal(raw, out) {
		t.Fatalf("exact byte limit rejected: %v", err)
	}
	assertRejected(t, append(raw, ' '), "jcs: input exceeds size limit")
	assertRejected(t, bytes.Repeat([]byte{'['}, MaxInputBytes+1), "jcs: input exceeds size limit")
	count := (MaxInputBytes-1)/22 + 1
	expanding := []byte("[" + strings.Repeat("1e20,", count-1) + "1e20]")
	assertRejected(t, expanding, "jcs: output exceeds size limit")
}

func TestDecoderErrorsArePrivate(t *testing.T) {
	for _, raw := range []string{`"\q"`, `"\uZZZZ"`, `"\u12`, `@`, `12345678987654321e9999`} {
		d := decoder{data: []byte(raw)}
		_, err := d.value()
		if err == nil || errors.Unwrap(err) != nil {
			t.Fatalf("expected a standalone parser error, got %v", err)
		}
		for _, secret := range []string{`\q`, `ZZZZ`, `@`, `12345678987654321`} {
			if strings.Contains(fmt.Sprintf("%v %+v %#v", err, err, err), secret) {
				t.Fatal("parser error disclosed input")
			}
		}
	}
}

func assertCanonical(t *testing.T, raw, want string) {
	t.Helper()
	out, err := Canonicalize([]byte(raw))
	if err != nil || string(out) != want {
		t.Fatalf("canonical result = %q, %v; want %q", out, err, want)
	}
	if !json.Valid(out) || !utf8.Valid(out) {
		t.Fatal("canonical output is not valid JSON/UTF-8")
	}
	again, err := Canonicalize(out)
	if err != nil || !bytes.Equal(out, again) {
		t.Fatalf("canonicalization is not idempotent: %v", err)
	}
}

func assertRejected(t *testing.T, raw []byte, want string) {
	t.Helper()
	out, err := Canonicalize(raw)
	if out != nil {
		t.Fatal("rejected input returned canonical bytes")
	}
	assertPrivateError(t, err, want)
	hash, err := HashString(raw)
	if hash != "" {
		t.Fatal("rejected input returned a hash")
	}
	assertPrivateError(t, err, want)
}

func assertPrivateError(t *testing.T, err error, want string) {
	t.Helper()
	if err == nil || err.Error() != want {
		t.Fatalf("error = %v; want %q", err, want)
	}
	if errors.Unwrap(err) != nil {
		t.Fatal("error retained an underlying chain")
	}
	if wrapped, ok := err.(interface{ Unwrap() []error }); ok && len(wrapped.Unwrap()) != 0 {
		t.Fatal("error retained underlying errors")
	}
	var numErr *strconv.NumError
	var syntaxErr *json.SyntaxError
	if errors.As(err, &numErr) || errors.As(err, &syntaxErr) {
		t.Fatal("error retained parser details")
	}
	for _, secret := range []string{"secret-key", "secret-token", "secret-payload", "12345678987654321", `\ud800`, `\q`} {
		if strings.Contains(fmt.Sprintf("%v %+v %#v", err, err, err), secret) {
			t.Fatal("error disclosed input")
		}
	}
}

func nestJSON(raw string, depth int) string {
	for i := 0; i < depth; i++ {
		if i%2 == 0 {
			raw = `{"x":` + raw + `}`
		} else {
			raw = `[` + raw + `]`
		}
	}
	return raw
}
