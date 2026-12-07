package utils

import "encoding/json"

// StructToJSONString converts a struct or any value to its JSON string representation.
// It panics if the conversion fails, which is intended for development-time error detection.
func StructToJSONString(param interface{}) string {
	data, err := json.Marshal(param)
	if err != nil {
		panic(err)
	}
	return string(data)
}

// StructToJSONStringSafe converts a struct or any value to its JSON string representation.
// It returns an error instead of panicking, making it safe for production use.
func StructToJSONStringSafe(param interface{}) (string, error) {
	data, err := json.Marshal(param)
	if err != nil {
		return "", err
	}
	return string(data), nil
}

// StructToJSONPretty converts a struct or any value to a pretty-printed JSON string.
// It panics if the conversion fails.
func StructToJSONPretty(param interface{}) string {
	data, err := json.MarshalIndent(param, "", "  ")
	if err != nil {
		panic(err)
	}
	return string(data)
}
