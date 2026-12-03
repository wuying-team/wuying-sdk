// Package safejson provides bounded JSON decoding that never panics on
// hostile or malformed payloads. Network input is untrusted; helpers here
// enforce an explicit nesting-depth limit before decoding and validate JSON
// values without side effects.
package safejson

import (
	"encoding/json"
	"fmt"
)

// DefaultMaxDepth is the nesting depth accepted by the SDK by default.
// It bounds parser work on hostile frames far below the standard library's
// own stack-safety limit.
const DefaultMaxDepth = 64

// DepthError reports that a JSON document exceeded the allowed nesting.
type DepthError struct {
	Max   int
	Found int
}

func (e *DepthError) Error() string {
	return fmt.Sprintf("json nesting depth %d exceeds limit %d", e.Found, e.Max)
}

// CheckDepth scans data and returns a *DepthError when the nesting of
// objects/arrays exceeds max. It is a pure byte scan: strings and escapes
// are tracked so braces inside string literals never count.
func CheckDepth(data []byte, max int) error {
	if max <= 0 {
		max = DefaultMaxDepth
	}
	depth := 0
	inString := false
	escaped := false
	for _, b := range data {
		if inString {
			switch {
			case escaped:
				escaped = false
			case b == '\\':
				escaped = true
			case b == '"':
				inString = false
			}
			continue
		}
		switch b {
		case '"':
			inString = true
		case '{', '[':
			depth++
			if depth > max {
				return &DepthError{Max: max, Found: depth}
			}
		case '}', ']':
			if depth > 0 {
				depth--
			}
		}
	}
	return nil
}

// Unmarshal decodes data into v, first enforcing the depth bound. It never
// panics; a *DepthError or *json.SyntaxError/*json.UnmarshalTypeError is
// returned as a regular error.
func Unmarshal(data []byte, v any, maxDepth int) error {
	if err := CheckDepth(data, maxDepth); err != nil {
		return err
	}
	if err := json.Unmarshal(data, v); err != nil {
		return err
	}
	return nil
}

// Valid reports whether data is well-formed JSON within the depth bound.
func Valid(data []byte, maxDepth int) bool {
	if err := CheckDepth(data, maxDepth); err != nil {
		return false
	}
	return json.Valid(data)
}

// ValidObject reports whether data is a well-formed JSON object within the
// depth bound. Empty and null values are rejected.
func ValidObject(data []byte, maxDepth int) bool {
	if len(data) == 0 {
		return false
	}
	if !Valid(data, maxDepth) {
		return false
	}
	for _, b := range data {
		switch b {
		case ' ', '\t', '\n', '\r':
			continue
		case '{':
			return true
		default:
			return false
		}
	}
	return false
}
