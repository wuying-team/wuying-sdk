package manager

import "fmt"

// CallOption configures a single API call.
type CallOption func(*callOptions)

type callOptions struct {
	asyncCallback func(result interface{}, err error)
}

// WithAsync enables async mode. The callback is invoked in a goroutine
// when the operation completes with either the result or an error.
//
// Usage:
//
//	// Synchronous (default)
//	msg, err := mgr.SendTextMessage(ctx, req)
//
//	// Asynchronous
//	mgr.SendTextMessage(ctx, req, manager.WithAsync(func(result interface{}, err error) {
//	    msg := result.(*model.Message)
//	    // handle result or error
//	}))
func WithAsync(callback func(result interface{}, err error)) CallOption {
	return func(o *callOptions) {
		o.asyncCallback = callback
	}
}

// CallOptionsFrom extracts the async callback from call options.
// Returns nil if no async callback is configured.
func CallOptionsFrom(opts []CallOption) func(result interface{}, err error) {
	if len(opts) == 0 {
		return nil
	}
	co := &callOptions{}
	for _, opt := range opts {
		opt(co)
	}
	return co.asyncCallback
}

// safeGo runs fn in a goroutine with panic recovery.
// If a panic occurs, the callback receives a descriptive error.
func safeGo(callback func(interface{}, error), fn func()) {
	go func() {
		defer func() {
			if r := recover(); r != nil {
				if callback != nil {
					callback(nil, fmt.Errorf("wuying: async panic recovered: %v", r))
				}
			}
		}()
		fn()
	}()
}
