package service

import (
	"context"
	"errors"
	"math"
	"math/rand"
	"time"

	"github.com/aliyun/wuying-sdk-go/model"
)

// Retryer implements exponential backoff retry logic.
type Retryer struct {
	MaxAttempts    int
	BaseDelay      time.Duration
	MaxDelay       time.Duration
	retryableCheck func(error) bool
}

// NewRetryer creates a Retryer with default settings.
// maxAttempts is the total number of attempts (must be >= 1; 0 is treated as 1).
func NewRetryer(maxAttempts int, baseDelay, maxDelay time.Duration) *Retryer {
	if maxAttempts <= 0 {
		maxAttempts = 1 // always attempt at least once
	}
	return &Retryer{
		MaxAttempts:    maxAttempts,
		BaseDelay:      baseDelay,
		MaxDelay:       maxDelay,
		retryableCheck: isRetryable,
	}
}

// Do executes fn with retry logic. It uses exponential backoff with jitter.
func (r *Retryer) Do(ctx context.Context, fn func() error) error {
	var lastErr error
	for attempt := 0; attempt < r.MaxAttempts; attempt++ {
		lastErr = fn()
		if lastErr == nil {
			return nil
		}
		if r.retryableCheck != nil && !r.retryableCheck(lastErr) {
			return lastErr
		}
		if attempt < r.MaxAttempts-1 {
			delay := r.calcDelay(attempt)
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(delay):
			}
		}
	}
	return lastErr
}

func (r *Retryer) calcDelay(attempt int) time.Duration {
	delay := float64(r.BaseDelay) * math.Pow(2, float64(attempt))
	if delay > float64(r.MaxDelay) {
		delay = float64(r.MaxDelay)
	}
	// Add jitter: +/- 25%
	jitter := delay * 0.25 * (2*rand.Float64() - 1)
	return time.Duration(delay + jitter)
}

// isRetryable determines whether an error should be retried.
func isRetryable(err error) bool {
	if err == nil {
		return false
	}
	var netErr *model.NetworkError
	if errors.As(err, &netErr) {
		return true
	}
	var timeoutErr *model.TimeoutError
	if errors.As(err, &timeoutErr) {
		return true
	}
	var serverErr *model.ServerError
	if errors.As(err, &serverErr) {
		return true
	}
	var rateLimitErr *model.RateLimitError
	if errors.As(err, &rateLimitErr) {
		return true
	}
	return false
}
