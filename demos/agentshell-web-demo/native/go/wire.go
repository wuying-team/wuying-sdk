package main

import (
	"encoding/json"
	"reflect"
	"strings"
)

// SDK wire conversion only: legacy cloud snake_case tags, embedded business refs,
// decimal Int64 strings and binary values retain their native SDK meanings.
func nodeField(tag string) string {
	parts := strings.Split(tag, "_")
	out := parts[0]
	for _, p := range parts[1:] {
		if p != "" {
			out += strings.ToUpper(p[:1]) + p[1:]
		}
	}
	if tag == "support_os_list" {
		out = "supportOSList"
	}
	if tag == "desktop_id" {
		out = "desktopID"
	}
	return out
}

type inputField struct {
	tag string
	t   reflect.Type
}

func requestFields(t reflect.Type, out map[string]inputField) {
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	if t.Kind() != reflect.Struct {
		return
	}
	for i := 0; i < t.NumField(); i++ {
		f := t.Field(i)
		tag := strings.Split(f.Tag.Get("json"), ",")[0]
		if f.PkgPath != "" || tag == "-" {
			continue
		}
		if f.Anonymous && tag == "" {
			requestFields(f.Type, out)
			continue
		}
		if tag == "" {
			tag = strings.ToLower(f.Name[:1]) + f.Name[1:]
		}
		name := nodeField(tag)
		if f.Name == "DesktopId" {
			name = "desktopId"
		}
		out[name] = inputField{tag, f.Type}
		out[tag] = inputField{tag, f.Type}
	}
}
func wireInput(value any, t reflect.Type, depth int) (any, error) {
	if depth > 64 {
		return nil, invalid()
	}
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	if value == nil {
		return nil, nil
	}
	switch t.Kind() {
	case reflect.Struct:
		src, ok := value.(map[string]any)
		if !ok {
			return nil, invalid()
		}
		fields := map[string]inputField{}
		requestFields(t, fields)
		out := map[string]any{}
		for k, v := range src {
			field, ok := fields[k]
			if !ok {
				return nil, invalid()
			}
			converted, e := wireInput(v, field.t, depth+1)
			if e != nil {
				return nil, e
			}
			out[field.tag] = converted
		}
		return out, nil
	case reflect.Slice, reflect.Array:
		if t.Elem().Kind() == reflect.Uint8 {
			return value, nil
		}
		src, ok := value.([]any)
		if !ok {
			return nil, invalid()
		}
		out := []any{}
		for _, v := range src {
			converted, e := wireInput(v, t.Elem(), depth+1)
			if e != nil {
				return nil, e
			}
			out = append(out, converted)
		}
		return out, nil
	}
	return value, nil
}
func wireValue(value any) any { return wireReflect(reflect.ValueOf(value), 0) }
func wireReflect(v reflect.Value, depth int) any {
	if !v.IsValid() || depth > 64 {
		return nil
	}
	if v.Kind() == reflect.Pointer || v.Kind() == reflect.Interface {
		if v.IsNil() {
			return nil
		}
		return wireReflect(v.Elem(), depth+1)
	}
	if v.CanInterface() {
		if marshaler, ok := v.Interface().(json.Marshaler); ok {
			raw, e := marshaler.MarshalJSON()
			if e == nil {
				return json.RawMessage(raw)
			}
		}
	}
	switch v.Kind() {
	case reflect.Struct:
		out := map[string]any{}
		for i := 0; i < v.NumField(); i++ {
			f := v.Type().Field(i)
			tag := strings.Split(f.Tag.Get("json"), ",")[0]
			if f.PkgPath != "" || tag == "-" {
				continue
			}
			if strings.Contains(f.Tag.Get("json"), "omitempty") && v.Field(i).IsZero() {
				continue
			}
			if f.Anonymous && tag == "" {
				if nested, ok := wireReflect(v.Field(i), depth+1).(map[string]any); ok {
					for k, v := range nested {
						out[k] = v
					}
				}
				continue
			}
			if tag == "" {
				tag = strings.ToLower(f.Name[:1]) + f.Name[1:]
			}
			out[nodeField(tag)] = wireReflect(v.Field(i), depth+1)
		}
		return out
	case reflect.Map:
		if v.IsNil() {
			return nil
		}
		out := map[string]any{}
		it := v.MapRange()
		for it.Next() {
			if it.Key().Kind() == reflect.String {
				out[it.Key().String()] = wireReflect(it.Value(), depth+1)
			}
		}
		return out
	case reflect.Slice, reflect.Array:
		if v.Kind() == reflect.Slice && v.IsNil() {
			return nil
		}
		if v.Type().Elem().Kind() == reflect.Uint8 {
			return v.Interface()
		}
		out := make([]any, v.Len())
		for i := range out {
			out[i] = wireReflect(v.Index(i), depth+1)
		}
		return out
	}
	return v.Interface()
}
