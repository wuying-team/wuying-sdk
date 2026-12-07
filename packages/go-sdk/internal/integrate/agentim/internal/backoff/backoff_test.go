package backoff

import (
	"context"
	"testing"
	"time"
)

func TestDelayFullJitter(t *testing.T) {
	policy := Policy{MaxAttempts: 3, BaseDelay: 100 * time.Millisecond, MaxDelay: 400 * time.Millisecond}
	// rand returns 0 -> delay 0 regardless of attempt.
	if got := Delay(stubRand{value: 0}, policy, 3); got != 0 {
		t.Errorf("Delay with 0 jitter = %s, want 0", got)
	}
	// rand returns the ceiling -> the ceiling itself.
	got := Delay(stubRand{value: 1 << 40}, policy, 3)
	if want := 400 * time.Millisecond; got != want {
		t.Errorf("Delay attempt 3 = %s, want %s", got, want)
	}
}

type stubRand struct{ value int64 }

func (s stubRand) Int63n(n int64) int64 {
	if n <= 0 {
		return 0
	}
	if s.value >= n {
		return n - 1
	}
	return s.value
}

func TestPolicyValidate(t *testing.T) {
	if err := (Policy{MaxAttempts: 3, BaseDelay: time.Millisecond, MaxDelay: time.Second}).Validate(); err != nil {
		t.Errorf("valid policy rejected: %v", err)
	}
	if err := (Policy{MaxAttempts: 0, BaseDelay: time.Millisecond, MaxDelay: time.Second}).Validate(); err == nil {
		t.Error("zero attempts accepted")
	}
	if err := (Policy{MaxAttempts: 3, BaseDelay: 0, MaxDelay: time.Second}).Validate(); err == nil {
		t.Error("zero base delay accepted")
	}
	if err := (Policy{MaxAttempts: 3, BaseDelay: time.Second, MaxDelay: time.Millisecond}).Validate(); err == nil {
		t.Error("max < base accepted")
	}
}

type clockStub struct{ ch chan time.Time }

func (c clockStub) Now() time.Time { return time.Now() }
func (c clockStub) NewTimer(time.Duration) Timer {
	return timerStub{ch: c.ch}
}

type timerStub struct{ ch chan time.Time }

func (t timerStub) C() <-chan time.Time { return t.ch }
func (t timerStub) Stop()               {}

func TestSleepInterruptedByContext(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := Sleep(ctx, clockStub{ch: make(chan time.Time, 1)}, time.Hour); err == nil {
		t.Error("cancelled context slept without error")
	}
}

func TestSleepReturnsAfterTimer(t *testing.T) {
	ch := make(chan time.Time, 1)
	ch <- time.Now()
	if err := Sleep(context.Background(), clockStub{ch: ch}, time.Microsecond); err != nil {
		t.Errorf("Sleep with fired timer: %v", err)
	}
}
