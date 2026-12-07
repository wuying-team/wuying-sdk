package config

import "testing"

func TestPublicRelayDataLimit(t *testing.T) {
	for _, limit := range []int{0, 1, 1024, 10 << 20} {
		cfg, err := MergeToInternal(&UserConfig{RelayMaxDataBytes: limit})
		if err != nil {
			t.Fatal(err)
		}
		want := limit
		if want == 0 {
			want = 10 << 20
		}
		if cfg.RelayMaxDataBytes() != want {
			t.Fatalf("want %d got %d", want, cfg.RelayMaxDataBytes())
		}
	}
	for _, limit := range []int{-1, (10 << 20) + 1} {
		if _, err := MergeToInternal(&UserConfig{RelayMaxDataBytes: limit}); err == nil {
			t.Fatalf("accepted %d", limit)
		}
	}
}
