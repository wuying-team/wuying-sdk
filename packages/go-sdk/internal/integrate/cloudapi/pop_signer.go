package cloudapi

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"encoding/base64"
	"fmt"
	"net/url"
	"sort"
	"strings"
	"time"
)

// --- Utility functions ---

// UUIDv4 generates a UUID v4 using crypto/rand.
func UUIDv4() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = (b[6] & 0x0f) | 0x40 // version 4
	b[8] = (b[8] & 0x3f) | 0x80 // variant 10
	return fmt.Sprintf("%08x-%04x-%04x-%04x-%012x",
		b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

// CurrentTimestamp returns the current UTC time in POP API format.
func CurrentTimestamp() string {
	return time.Now().UTC().Format("2006-01-02T15:04:05Z")
}

// EncodeParams encodes parameters as a URL query string suitable for POST body.
// Keys are sorted alphabetically, values are URL-encoded.
func EncodeParams(params map[string]string) string {
	keys := make([]string, 0, len(params))
	for k := range params {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	pairs := make([]string, 0, len(keys))
	for _, k := range keys {
		pairs = append(pairs, url.QueryEscape(k)+"="+url.QueryEscape(params[k]))
	}
	return strings.Join(pairs, "&")
}

// --- POP RPC signing ---

// PopCommonParams constructs the standard common parameters for an Alibaba Cloud POP RPC API call.
func PopCommonParams(accessKeyID, action, version string) map[string]string {
	return map[string]string{
		"Action":           action,
		"Version":          version,
		"Format":           "JSON",
		"AccessKeyId":      accessKeyID,
		"SignatureMethod":  "HMAC-SHA1",
		"SignatureVersion": "1.0",
		"SignatureNonce":   UUIDv4(),
		"Timestamp":        CurrentTimestamp(),
	}
}

// SignRPC computes the Alibaba Cloud POP RPC V1 signature.
// It takes the HTTP method, all request parameters (common + API-specific),
// and the access key secret. Returns the Base64-encoded HMAC-SHA1 signature.
func SignRPC(method string, params map[string]string, accessKeySecret string) string {
	canonicalQS := buildCanonicalQueryString(params)

	stringToSign := strings.ToUpper(method) +
		"&" + percentEncode("/") +
		"&" + percentEncode(canonicalQS)

	// HMAC-SHA1 with key = accessKeySecret + "&"
	mac := hmac.New(sha1.New, []byte(accessKeySecret+"&"))
	mac.Write([]byte(stringToSign))
	return base64.StdEncoding.EncodeToString(mac.Sum(nil))
}

// buildCanonicalQueryString builds the canonical query string for signing.
// Parameters are sorted alphabetically by key, each key=value pair percent-encoded.
func buildCanonicalQueryString(params map[string]string) string {
	keys := make([]string, 0, len(params))
	for k := range params {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	pairs := make([]string, 0, len(keys))
	for _, k := range keys {
		pairs = append(pairs, percentEncode(k)+"="+percentEncode(params[k]))
	}
	return strings.Join(pairs, "&")
}

// percentEncode encodes a string per Alibaba Cloud POP API specification.
// Standard URL encoding with: + -> %20, * -> %2A, %7E -> ~
func percentEncode(s string) string {
	encoded := url.QueryEscape(s)
	encoded = strings.ReplaceAll(encoded, "+", "%20")
	encoded = strings.ReplaceAll(encoded, "*", "%2A")
	encoded = strings.ReplaceAll(encoded, "%7E", "~")
	return encoded
}

// BuildRPCURL constructs the full request URL with all parameters including the signature.
func BuildRPCURL(endpoint, method string, params map[string]string, accessKeySecret string) string {
	signature := SignRPC(method, params, accessKeySecret)
	params["Signature"] = signature

	keys := make([]string, 0, len(params))
	for k := range params {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	pairs := make([]string, 0, len(keys))
	for _, k := range keys {
		pairs = append(pairs, url.QueryEscape(k)+"="+url.QueryEscape(params[k]))
	}

	return endpoint + "/?" + strings.Join(pairs, "&")
}
