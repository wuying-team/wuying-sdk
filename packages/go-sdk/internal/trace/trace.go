package trace

import (
	"context"
	"crypto/rand"
	"fmt"
)

type contextKey struct{}

// ID generates a short random trace ID (8 hex chars).
func ID() string {
	var b [4]byte
	_, _ = rand.Read(b[:])
	return fmt.Sprintf("%x", b[:])
}

// FromContext extracts the trace ID from ctx. Returns "" if not set.
func FromContext(ctx context.Context) string {
	if v, ok := ctx.Value(contextKey{}).(string); ok {
		return v
	}
	return ""
}

// WithID returns a new context carrying the given trace ID.
func WithID(ctx context.Context, id string) context.Context {
	return context.WithValue(ctx, contextKey{}, id)
}

// OperationID builds a dynamic operation ID from method name and ctx trace.
// Format: "{method}_{traceID}" or "{method}_{random}" if no trace in ctx.
func OperationID(ctx context.Context, method string) string {
	tid := FromContext(ctx)
	if tid == "" {
		tid = ID()
	}
	return method + "_" + tid
}
