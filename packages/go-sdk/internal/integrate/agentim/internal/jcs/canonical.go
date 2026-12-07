// Package jcs implements the RFC 8785 JSON Canonicalization Scheme subset
// required by the Agent IM V2 contracts: object keys sorted by UTF-16 code
// units, minimal string escaping, ES6 number formatting. Hashes over
// canonicalized bytes are rendered as "sha256:" plus 64 lowercase hex
// characters (09 §2.5).
//
// Protocol errors never panic here: unparsable input is returned as an
// error so the caller can fail closed.
package jcs

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math"
	"sort"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/safejson"
)

// MaxInputBytes bounds JSON input and canonical output in bytes.
const MaxInputBytes = 8 << 20

// MaxDepth bounds nested JSON objects and arrays.
const MaxDepth = 64

// Canonicalize returns the JCS UTF-8 bytes of the raw JSON value.
func Canonicalize(raw []byte) ([]byte, error) {
	return CanonicalizeWithLimit(raw, MaxInputBytes)
}

// CanonicalizeWithLimit 仅让中继按完整帧预算规范化；默认 API 的 8 MiB 限制保持不变。
// 输入可能有空白或转义，调用方仍须对返回的规范字节再次应用业务 data 上限。
func CanonicalizeWithLimit(raw []byte, maxBytes int) ([]byte, error) {
	if maxBytes < 1 || len(raw) > maxBytes {
		return nil, errors.New("jcs: input exceeds size limit")
	}
	if !utf8.Valid(raw) {
		return nil, errors.New("jcs: invalid UTF-8")
	}
	if err := safejson.CheckDepth(raw, MaxDepth); err != nil {
		return nil, errors.New("jcs: nesting exceeds depth limit")
	}
	if !json.Valid(raw) {
		return nil, errors.New("jcs: invalid JSON")
	}
	dec := &decoder{data: raw}
	dec.skipWhitespace()
	out, err := dec.value()
	if err != nil {
		return nil, err
	}
	dec.skipWhitespace()
	if dec.pos != len(dec.data) {
		return nil, errors.New("jcs: trailing data after JSON value")
	}
	if len(out) > maxBytes {
		return nil, errors.New("jcs: output exceeds size limit")
	}
	return out, nil
}

// HashString canonicalizes raw JSON and returns "sha256:" + hex digest.
func HashString(raw []byte) (string, error) {
	canonical, err := Canonicalize(raw)
	if err != nil {
		return "", err
	}
	return HashBytes(canonical), nil
}

// HashBytes renders the wire hash of already canonicalized bytes.
func HashBytes(canonical []byte) string {
	sum := sha256.Sum256(canonical)
	return "sha256:" + hex.EncodeToString(sum[:])
}

type decoder struct {
	data []byte
	pos  int
}

func (d *decoder) skipWhitespace() {
	for d.pos < len(d.data) {
		switch d.data[d.pos] {
		case ' ', '\t', '\n', '\r':
			d.pos++
		default:
			return
		}
	}
}

func (d *decoder) value() ([]byte, error) {
	if d.pos >= len(d.data) {
		return nil, errors.New("jcs: unexpected end of input")
	}
	switch d.data[d.pos] {
	case '{':
		return d.object()
	case '[':
		return d.array()
	case '"':
		s, err := d.stringToken()
		if err != nil {
			return nil, err
		}
		return appendString(nil, s), nil
	case 't':
		if d.consume("true") {
			return []byte("true"), nil
		}
		return nil, errors.New("jcs: invalid literal")
	case 'f':
		if d.consume("false") {
			return []byte("false"), nil
		}
		return nil, errors.New("jcs: invalid literal")
	case 'n':
		if d.consume("null") {
			return []byte("null"), nil
		}
		return nil, errors.New("jcs: invalid literal")
	default:
		return d.number()
	}
}

func (d *decoder) consume(lit string) bool {
	end := d.pos + len(lit)
	if end > len(d.data) || string(d.data[d.pos:end]) != lit {
		return false
	}
	// A literal must not be followed by a name character.
	if end < len(d.data) && isNameChar(d.data[end]) {
		return false
	}
	d.pos = end
	return true
}

func isNameChar(c byte) bool {
	return c == '_' || c == '-' || c == '.' || c == '+' ||
		(c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
}

func (d *decoder) object() ([]byte, error) {
	d.pos++ // '{'
	type member struct {
		key     string
		sortKey []uint16
		value   []byte
	}
	var members []member
	seen := make(map[string]struct{})
	d.skipWhitespace()
	if d.pos < len(d.data) && d.data[d.pos] == '}' {
		d.pos++
		return []byte("{}"), nil
	}
	for {
		d.skipWhitespace()
		if d.pos >= len(d.data) || d.data[d.pos] != '"' {
			return nil, errors.New("jcs: object key must be a string")
		}
		key, err := d.stringToken()
		if err != nil {
			return nil, err
		}
		if _, exists := seen[key]; exists {
			return nil, errors.New("jcs: duplicate object member")
		}
		seen[key] = struct{}{}
		d.skipWhitespace()
		if d.pos >= len(d.data) || d.data[d.pos] != ':' {
			return nil, errors.New("jcs: missing ':' in object")
		}
		d.pos++
		d.skipWhitespace()
		val, err := d.value()
		if err != nil {
			return nil, err
		}
		members = append(members, member{key: key, sortKey: utf16.Encode([]rune(key)), value: val})
		d.skipWhitespace()
		if d.pos >= len(d.data) {
			return nil, errors.New("jcs: unterminated object")
		}
		switch d.data[d.pos] {
		case ',':
			d.pos++
		case '}':
			d.pos++
			sort.Slice(members, func(i, j int) bool {
				return utf16Less(members[i].sortKey, members[j].sortKey)
			})
			out := []byte{'{'}
			for i, m := range members {
				if i > 0 {
					out = append(out, ',')
				}
				out = appendString(out, m.key)
				out = append(out, ':')
				out = append(out, m.value...)
			}
			return append(out, '}'), nil
		default:
			return nil, errors.New("jcs: expected ',' or '}' in object")
		}
	}
}

func (d *decoder) array() ([]byte, error) {
	d.pos++ // '['
	out := []byte{'['}
	d.skipWhitespace()
	if d.pos < len(d.data) && d.data[d.pos] == ']' {
		d.pos++
		return append(out, ']'), nil
	}
	first := true
	for {
		if !first {
			out = append(out, ',')
		}
		first = false
		d.skipWhitespace()
		val, err := d.value()
		if err != nil {
			return nil, err
		}
		out = append(out, val...)
		d.skipWhitespace()
		if d.pos >= len(d.data) {
			return nil, errors.New("jcs: unterminated array")
		}
		switch d.data[d.pos] {
		case ',':
			d.pos++
		case ']':
			d.pos++
			return append(out, ']'), nil
		default:
			return nil, errors.New("jcs: expected ',' or ']' in array")
		}
	}
}

// stringToken reads a JSON string, validating escapes and surrogates, and
// returns the decoded value.
func (d *decoder) stringToken() (string, error) {
	d.pos++ // '"'
	var sb strings.Builder
	for d.pos < len(d.data) {
		c := d.data[d.pos]
		switch {
		case c == '"':
			d.pos++
			return sb.String(), nil
		case c == '\\':
			d.pos++
			if d.pos >= len(d.data) {
				return "", errors.New("jcs: unterminated escape")
			}
			esc := d.data[d.pos]
			switch esc {
			case '"', '\\', '/':
				sb.WriteByte(esc)
				d.pos++
			case 'b':
				sb.WriteByte('\b')
				d.pos++
			case 'f':
				sb.WriteByte('\f')
				d.pos++
			case 'n':
				sb.WriteByte('\n')
				d.pos++
			case 'r':
				sb.WriteByte('\r')
				d.pos++
			case 't':
				sb.WriteByte('\t')
				d.pos++
			case 'u':
				r, err := d.unicodeEscape()
				if err != nil {
					return "", err
				}
				sb.WriteRune(r)
			default:
				return "", errors.New("jcs: invalid escape")
			}
		case c < 0x20:
			return "", errors.New("jcs: unescaped control character in string")
		default:
			sb.WriteByte(c)
			d.pos++
		}
	}
	return "", errors.New("jcs: unterminated string")
}

func (d *decoder) unicodeEscape() (rune, error) {
	// d.pos points at 'u'
	if d.pos+4 >= len(d.data) {
		return 0, errors.New("jcs: truncated \\u escape")
	}
	hexDigits := string(d.data[d.pos+1 : d.pos+5])
	v, err := strconv.ParseUint(hexDigits, 16, 32)
	if err != nil {
		return 0, errors.New("jcs: invalid \\u escape")
	}
	d.pos += 5
	r := rune(v)
	if utf16.IsSurrogate(r) {
		if d.pos+5 < len(d.data) && d.data[d.pos] == '\\' && d.data[d.pos+1] == 'u' {
			hex2 := string(d.data[d.pos+2 : d.pos+6])
			v2, err := strconv.ParseUint(hex2, 16, 32)
			if err == nil {
				if combined := utf16.DecodeRune(r, rune(v2)); combined != 0xFFFD {
					d.pos += 6
					return combined, nil
				}
			}
		}
		return 0, errors.New("jcs: unpaired surrogate")
	}
	return r, nil
}

// number parses one JSON number token and emits the ES6 canonical form.
func (d *decoder) number() ([]byte, error) {
	start := d.pos
	for d.pos < len(d.data) && isNumberChar(d.data[d.pos]) {
		d.pos++
	}
	if start == d.pos {
		return nil, errors.New("jcs: unexpected character")
	}
	token := string(d.data[start:d.pos])
	f, err := strconv.ParseFloat(token, 64)
	if err != nil {
		// ES6 underflow (for example 1e-1000) parses to 0; overflow is an
		// Infinity literal and must be rejected.
		if errors.Is(err, strconv.ErrRange) && f == 0 {
			return []byte("0"), nil
		}
		return nil, errors.New("jcs: invalid number")
	}
	formatted, err := FormatES6Number(f)
	if err != nil {
		return nil, err
	}
	return []byte(formatted), nil
}

func isNumberChar(c byte) bool {
	return (c >= '0' && c <= '9') || c == '-' || c == '+' || c == '.' || c == 'e' || c == 'E'
}

// FormatES6Number renders a float64 per ECMA-262 Number::toString, which is
// the number form mandated by RFC 8785.
func FormatES6Number(f float64) (string, error) {
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return "", errors.New("jcs: NaN and Infinity are not allowed")
	}
	if f == 0 {
		return "0", nil
	}
	neg := math.Signbit(f)
	if neg {
		f = -f
	}
	// Shortest round-trip digits in the form d.dddde±XX.
	exp := strconv.FormatFloat(f, 'e', -1, 64)
	eIdx := strings.IndexByte(exp, 'e')
	if eIdx < 0 {
		return "", errors.New("jcs: unexpected exponent formatting")
	}
	mantissa := exp[:eIdx]
	exp10, err := strconv.Atoi(exp[eIdx+1:])
	if err != nil {
		return "", errors.New("jcs: unexpected exponent formatting")
	}
	digits := strings.Replace(mantissa, ".", "", 1)
	digits = strings.TrimRight(digits, "0")
	if digits == "" {
		digits = "0"
	}
	k := len(digits)
	n := exp10 + 1 // position of the decimal point relative to the digits

	var out string
	switch {
	case k <= n && n <= 21:
		out = digits + strings.Repeat("0", n-k)
	case 0 < n && n <= 21:
		out = digits[:n] + "." + digits[n:]
	case -6 < n && n <= 0:
		out = "0." + strings.Repeat("0", -n) + digits
	default:
		// Exponential form: one digit, optional fraction, exponent n-1.
		head := digits[:1]
		tail := ""
		if k > 1 {
			tail = "." + digits[1:]
		}
		expValue := n - 1
		sign := "+"
		if expValue < 0 {
			sign = "-"
			expValue = -expValue
		}
		out = head + tail + "e" + sign + strconv.Itoa(expValue)
	}
	if neg {
		out = "-" + out
	}
	return out, nil
}

// appendString writes a minimally escaped JSON string (RFC 8785 §3.2.2.2).
func appendString(out []byte, s string) []byte {
	out = append(out, '"')
	for _, r := range s {
		switch r {
		case '"':
			out = append(out, '\\', '"')
		case '\\':
			out = append(out, '\\', '\\')
		case '\b':
			out = append(out, '\\', 'b')
		case '\f':
			out = append(out, '\\', 'f')
		case '\n':
			out = append(out, '\\', 'n')
		case '\r':
			out = append(out, '\\', 'r')
		case '\t':
			out = append(out, '\\', 't')
		default:
			if r < 0x20 {
				const hexDigits = "0123456789abcdef"
				out = append(out, '\\', 'u', '0', '0', hexDigits[(r>>4)&0xF], hexDigits[r&0xF])
			} else {
				out = utf8AppendRune(out, r)
			}
		}
	}
	return append(out, '"')
}

func utf8AppendRune(out []byte, r rune) []byte {
	return utf8.AppendRune(out, r)
}

// utf16Less compares UTF-16 code units as RFC 8785 requires.
func utf16Less(a, b []uint16) bool {
	for i := 0; i < len(a) && i < len(b); i++ {
		if a[i] != b[i] {
			return a[i] < b[i]
		}
	}
	return len(a) < len(b)
}
