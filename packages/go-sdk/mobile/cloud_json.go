package mobile

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	m "github.com/aliyun/wuying-sdk-go/model"
	"reflect"
	"strings"
)

// Cloud structs retain their existing Go JSON contract. Only the mobile wire uses Node field names.
func nodeField(tag string) string {
	parts := strings.Split(tag, "_")
	if len(parts) == 1 {
		return tag
	}
	out := parts[0]
	for _, p := range parts[1:] {
		if p != "" {
			out += strings.ToUpper(p[:1]) + p[1:]
		}
	}
	switch tag {
	case "support_os_list":
		return "supportOSList"
	case "desktop_id":
		return "desktopID"
	}
	return out
}
func cloudField(f reflect.StructField, input bool) string {
	tag := strings.Split(f.Tag.Get("json"), ",")[0]
	if tag == "" {
		tag = strings.ToLower(f.Name[:1]) + f.Name[1:]
	}
	if input {
		switch f.Name {
		case "DesktopId":
			return "desktopId"
		case "DesktopID":
			return "desktopID"
		case "CategoryID":
			return "categoryID"
		}
	}
	return nodeField(tag)
}
func cloudInput(v any, t reflect.Type) (any, error) {
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	if v == nil {
		if t.Kind() == reflect.Bool {
			return nil, invalid()
		}
		return nil, nil
	}
	switch t.Kind() {
	case reflect.Struct:
		src, ok := v.(map[string]any)
		if !ok {
			return nil, invalid()
		}
		out := map[string]any{}
		fields := map[string]reflect.StructField{}
		for i := 0; i < t.NumField(); i++ {
			f := t.Field(i)
			if t.Name() == "GenerateSceneUrlRequest" && (f.Name == "Scene" || f.Name == "ClientOS" || f.Name == "ClientType" || f.Name == "Uuid") {
				continue
			}
			if f.PkgPath != "" || f.Tag.Get("json") == "-" {
				continue
			}
			fields[cloudField(f, true)] = f
		}
		for k, v := range src {
			f, ok := fields[k]
			if !ok {
				return nil, invalid()
			}
			converted, e := cloudInput(v, f.Type)
			if e != nil {
				return nil, e
			}
			tag := strings.Split(f.Tag.Get("json"), ",")[0]
			if tag == "" {
				tag = f.Name
			}
			out[tag] = converted
		}
		return out, nil
	case reflect.Slice:
		src, ok := v.([]any)
		if !ok {
			return nil, invalid()
		}
		out := make([]any, len(src))
		for i, v := range src {
			var e error
			out[i], e = cloudInput(v, t.Elem())
			if e != nil {
				return nil, e
			}
		}
		return out, nil
	}
	return v, nil
}
func decodeCloudRequest(raw []byte, out any) error {
	if len(raw) == 0 || len(raw) > maxJSON {
		return invalid()
	}
	var value any
	d := json.NewDecoder(bytes.NewReader(raw))
	d.UseNumber()
	if d.Decode(&value) != nil {
		return invalid()
	}
	var check any
	if decodeRequest(raw, &check) != nil {
		return invalid()
	}
	t := reflect.TypeOf(out).Elem()
	converted, e := cloudInput(value, t)
	if e != nil {
		return e
	}
	b, e := json.Marshal(converted)
	if e != nil {
		return invalid()
	}
	if e = decodeRequest(b, out); e != nil {
		return e
	}
	v := reflect.ValueOf(out).Elem()
	if v.Kind() == reflect.Pointer && !v.IsNil() {
		v = v.Elem()
	}
	if v.Kind() == reflect.Struct {
		if field := v.FieldByName("FillAgentSet"); field.IsValid() && field.CanSet() {
			_, present := value.(map[string]any)["fillAgent"]
			field.SetBool(present)
		}
		if v.Type().Name() == "SetSkillEnabledRequest" {
			if _, ok := value.(map[string]any)["enabled"]; !ok {
				return invalid()
			}
		}
	}
	return nil
}
func cloudValue(v any) any { return cloudReflect(reflect.ValueOf(v)) }
func cloudReflect(v reflect.Value) any {
	if !v.IsValid() {
		return nil
	}
	if v.Kind() == reflect.Pointer || v.Kind() == reflect.Interface {
		if v.IsNil() {
			return nil
		}
		return cloudReflect(v.Elem())
	}
	switch v.Kind() {
	case reflect.Struct:
		// time.Time and other JSON scalars must retain their marshaling contract.
		if marshaler, ok := v.Interface().(json.Marshaler); ok {
			if b, e := marshaler.MarshalJSON(); e == nil {
				var scalar any
				if json.Unmarshal(b, &scalar) == nil {
					return scalar
				}
			}
		}
		if v.Type().Name() == "GenerateSceneUrlResponse" {
			return map[string]any{"items": cloudReflect(v.FieldByName("Items"))}
		}
		out := map[string]any{}
		for i := 0; i < v.NumField(); i++ {
			f := v.Type().Field(i)
			if f.PkgPath != "" || f.Tag.Get("json") == "-" {
				continue
			}
			if strings.Contains(f.Tag.Get("json"), "omitempty") && v.Field(i).IsZero() {
				continue
			}
			out[cloudField(f, false)] = cloudReflect(v.Field(i))
		}
		return out
	case reflect.Slice, reflect.Array:
		out := make([]any, v.Len())
		for i := range out {
			out[i] = cloudReflect(v.Index(i))
		}
		return out
	case reflect.Map:
		out := map[string]any{}
		it := v.MapRange()
		for it.Next() {
			if it.Key().Kind() == reflect.String {
				out[it.Key().String()] = cloudReflect(it.Value())
			}
		}
		return out
	}
	return v.Interface()
}
func cloudWrite(name string) bool {
	switch name {
	case "skill.setSkillEnabled", "skill.entInstallSkills", "skill.entUninstallSkills", "runtime.approveFotaUpdate", "runtime.generateSceneKey":
		return true
	}
	return false
}
func cloudFailure(e error, write bool) error {
	if e == nil {
		return nil
	}
	var b *m.BusinessError
	if errors.As(e, &b) {
		return e
	}
	outcome := "not_started"
	if write {
		outcome = "unknown"
	}
	code := "SDK_ERROR"
	switch {
	case errors.Is(e, context.Canceled):
		code = "CANCELLED"
	case errors.Is(e, context.DeadlineExceeded):
		code = "TIMEOUT"
	}
	var a *m.AuthError
	if errors.As(e, &a) {
		code = "UNAUTHENTICATED"
	}
	var p *m.PermissionError
	if errors.As(e, &p) {
		code = "FORBIDDEN"
	}
	result := m.NewBusinessError(code, outcome)
	// Keep diagnostic correlation IDs, never API messages, endpoints or response bodies.
	switch v := e.(type) {
	case *m.AuthError:
		result.TraceID = v.RequestID
	case *m.PermissionError:
		result.TraceID = v.RequestID
	case *m.RateLimitError:
		result.TraceID = v.RequestID
	case *m.ServerError:
		result.TraceID = v.RequestID
	case *m.CloudBusinessError:
		result.TraceID = v.RequestID
	case *m.SDKError:
		result.TraceID = v.RequestID
	}
	var api *m.APIError
	if errors.As(e, &api) {
		// Match the existing Node/Go cloud service classifier: both statuses are authentication failures.
		if api.StatusCode == 401 || api.StatusCode == 403 {
			result.Code = "UNAUTHENTICATED"
		}
		result.TraceID = api.RequestID
	}
	return result
}
