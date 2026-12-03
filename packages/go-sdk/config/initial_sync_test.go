package config

import "testing"

// 根配置在构造时验证并复制，与底层传输保持同一默认值和合法范围。
func TestInitialSyncDefaultsValidationAndCopy(t *testing.T) {
	for _, limit := range []int{0, 1, 10, 100} {
		input := &InitialSyncConfig{ReadyGroupLimit: limit, WaitForAllGroups: true}
		cfg, err := MergeToInternal(&UserConfig{InitialSync: input})
		if err != nil {
			t.Fatal(err)
		}
		want := limit
		if want == 0 {
			want = 5
		}
		input.ReadyGroupLimit = 99
		got := cfg.InitialSync()
		if got.ReadyGroupLimit != want || !got.WaitForAllGroups {
			t.Fatalf("configuration not copied: %+v", got)
		}
		got.ReadyGroupLimit = 2
		if cfg.InitialSync().ReadyGroupLimit != want {
			t.Fatal("getter leaked mutable configuration")
		}
	}
	cfg, err := MergeToInternal(nil)
	if err != nil || cfg.InitialSync() != (InitialSyncConfig{ReadyGroupLimit: 5}) {
		t.Fatalf("default: %v %v", cfg, err)
	}
	for _, limit := range []int{-1, 101} {
		if _, err := MergeToInternal(&UserConfig{InitialSync: &InitialSyncConfig{ReadyGroupLimit: limit}}); err == nil {
			t.Fatalf("invalid limit accepted: %d", limit)
		}
	}
}
