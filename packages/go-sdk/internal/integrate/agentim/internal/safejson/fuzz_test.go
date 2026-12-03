package safejson

import "testing"

func FuzzUnmarshal(f *testing.F) {
	f.Add([]byte(`{"a":1,"b":[true,null,"x"]}`))
	f.Add([]byte(`{`))
	f.Add([]byte(`[[[[[[[[[[1]]]]]]]]]]`))
	f.Add([]byte(`"` + "\xff\xfe" + `"`))
	f.Fuzz(func(t *testing.T, data []byte) {
		var v any
		// Decoding untrusted bytes must never panic, regardless of input.
		_ = Unmarshal(data, &v, 16)
		_ = Valid(data, 16)
	})
}
