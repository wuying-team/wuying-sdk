package cloudapi

import (
	"bytes"
	"encoding/json"
	"github.com/aliyun/wuying-sdk-go/model"
	"strings"
)

func malformedSkillTaskGroup() error { return model.NewBusinessError("PROTOCOL_ERROR", "unknown") }

// A typed encoding/json struct accepts case-folded field names. Inspect the
// same key space before decoding; preserve a single alias, but reject multiple
// matching aliases/repeated keys instead of allowing last-value or merge rules
// to hide a different original task group.
func skillTaskGroupField(object []byte, field string) (json.RawMessage, error) {
	decoder := json.NewDecoder(bytes.NewReader(object))
	token, err := decoder.Token()
	if err != nil || token != json.Delim('{') {
		return nil, malformedSkillTaskGroup()
	}
	var value json.RawMessage
	found := false
	for decoder.More() {
		key, err := decoder.Token()
		if err != nil {
			return nil, malformedSkillTaskGroup()
		}
		var raw json.RawMessage
		if decoder.Decode(&raw) != nil {
			return nil, malformedSkillTaskGroup()
		}
		name, ok := key.(string)
		if !ok {
			return nil, malformedSkillTaskGroup()
		}
		if strings.EqualFold(name, field) {
			if found {
				return nil, malformedSkillTaskGroup()
			}
			found = true
			value = raw
		}
	}
	return value, nil
}

// validateSkillMutationTaskGroup inspects the original response before typed
// decoding/filtering can turn a nonempty malformed group into a valid subset.
// SkippedSkillIds is independent. A genuinely absent/null/empty group retains
// its existing no-op behavior; every member of a nonempty group must have an ID.
func validateSkillMutationTaskGroup(body []byte, enabled bool) error {
	var response map[string]json.RawMessage
	if json.Unmarshal(body, &response) != nil || response == nil {
		return nil
	} // preserve existing whole-response decode contract
	var group json.RawMessage
	var err error
	if enabled {
		var rawData json.RawMessage
		rawData, err = skillTaskGroupField(body, "Data")
		if err != nil {
			return err
		}
		var data map[string]json.RawMessage
		if json.Unmarshal(rawData, &data) != nil || data == nil {
			return nil
		}
		group, err = skillTaskGroupField(rawData, "TaskIds")
	} else {
		group, err = skillTaskGroupField(body, "OperationTasks")
	}
	if err != nil {
		return err
	}
	if len(group) == 0 {
		return nil
	}
	var rows []json.RawMessage
	if json.Unmarshal(group, &rows) != nil {
		return malformedSkillTaskGroup()
	}
	for _, row := range rows {
		idValue := row
		if !enabled {
			idValue, err = skillTaskGroupField(row, "TaskId")
			if err != nil {
				return err
			}
		}
		var id string
		if len(idValue) == 0 || json.Unmarshal(idValue, &id) != nil || strings.TrimSpace(id) == "" {
			return malformedSkillTaskGroup()
		}
	}
	return nil
}
