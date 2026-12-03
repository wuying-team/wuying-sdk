// Package backoff implements bounded, context-aware full-jitter backoff with
// injectable randomness and clock. Nothing here blocks on a global random
// source; every wait can be interrupted by context cancellation.
package backoff

import (
	"context"
	"fmt"
	"time"
)

// Rand is a non-blocking random source used for full jitter. It matches the
// method set of *math/rand.Rand so tests can inject a deterministic source.
// It is never used to produce tokens, credentials or any security material.
type Rand interface {
	Int63n(n int64) int64
}

// Clock is the injectable time source.
type Clock interface {
	Now() time.Time
	NewTimer(d time.Duration) Timer
}

// Timer is the minimal timer abstraction needed for cancellable sleeps.
type Timer interface {
	C() <-chan time.Time
	Stop()
}

// Policy bounds automatic retries for a single logical call. It never
// replaces caller-level periodic workers.
type Policy struct {
	MaxAttempts int
	BaseDelay   time.Duration
	MaxDelay    time.Duration
}

// Validate rejects unusable policies. Callers apply SDK defaults before
// validation; explicit negative values are always rejected.
func (p Policy) Validate() error {
	if p.MaxAttempts < 1 {
		return fmt.Errorf("backoff: MaxAttempts must be >= 1, got %d", p.MaxAttempts)
	}
	if p.BaseDelay <= 0 {
		return fmt.Errorf("backoff: BaseDelay must be positive, got %s", p.BaseDelay)
	}
	if p.MaxDelay <= 0 {
		return fmt.Errorf("backoff: MaxDelay must be positive, got %s", p.MaxDelay)
	}
	if p.MaxDelay < p.BaseDelay {
		return fmt.Errorf("backoff: MaxDelay %s is smaller than BaseDelay %s", p.MaxDelay, p.BaseDelay)
	}
	return nil
}

// Delay returns the full-jitter delay before the given 1-based retry
// attempt: a uniform value in [0, min(MaxDelay, BaseDelay*2^(attempt-1))].
func Delay(r Rand, p Policy, attempt int) time.Duration {
	if attempt < 1 {
		attempt = 1
	}
	ceiling := p.BaseDelay
	for i := 1; i < attempt; i++ {
		if ceiling >= p.MaxDelay {
			break
		}
		ceiling *= 2
		if ceiling <= 0 { // overflow guard
			ceiling = p.MaxDelay
			break
		}
	}
	if ceiling > p.MaxDelay {
		ceiling = p.MaxDelay
	}
	if r == nil {
		return ceiling
	}
	n := int64(ceiling)
	if n <= 0 {
		return 0
	}
	return time.Duration(r.Int63n(n + 1))
}

// Sleep waits for d or until ctx is done, whichever comes first. It is the
// only sanctioned way for the SDK to wait between attempts.
func Sleep(ctx context.Context, clk Clock, d time.Duration) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if d <= 0 {
		return nil
	}
	t := clk.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C():
		return nil
	}
}
