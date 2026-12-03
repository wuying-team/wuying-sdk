// Package agentim exposes internal protocol helpers to the SDK business adapter.
package agentim

import "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/jcs"

// CanonicalJSON uses the same single canonicalization implementation as IM.
func CanonicalJSON(raw []byte) ([]byte, error) { return jcs.Canonicalize(raw) }
