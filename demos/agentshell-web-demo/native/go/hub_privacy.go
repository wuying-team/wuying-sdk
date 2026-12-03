package business

import (
	"encoding/json"
	"strings"
)

func nativeHubKey(root, source, turn, item string) string {
	b, _ := json.Marshal([]string{root, source, turn, item})
	return string(b)
}
func nativeHiddenHub(raw []entry, v View) map[string]bool {
	hidden := map[string]bool{}
	bubbles := map[string]map[string]any{}
	items := map[string][]entry{}
	for _, e := range raw {
		if e.row.Source != "store" {
			continue
		}
		if e.row.DataType == "conversation_message" {
			bubbles[nativeHubKey(text(e.p["conversation_id"]), "", "", text(e.p["id"]))] = e.p
		}
		if isItem(e.row.DataType) {
			key := nativeHubKey(text(e.p["conversation_id"]), text(e.p["turn_id"]), "", "")
			items[key] = append(items[key], e)
		}
	}
	for _, message := range v.Messages {
		if message.CommittedSummary["contentRedacted"] != true {
			continue
		}
		p := bubbles[nativeHubKey(message.ConversationID, "", "", message.MessageID)]
		source := text(p["source_conversation_id"])
		if source == "" {
			continue
		}
		candidates := items[nativeHubKey(source, message.TurnID, "", "")]
		first, last := "", ""
		for _, e := range candidates {
			if e.p["msg_id"] == p["start_item_id"] {
				first = number(e.p["position"])
			}
			if e.p["msg_id"] == p["end_item_id"] {
				last = number(e.p["position"])
			}
		}
		if first == "" || last == "" {
			continue
		}
		for _, e := range candidates {
			position := number(e.p["position"])
			if compare(position, first) < 0 || compare(position, last) > 0 {
				continue
			}
			ids := []string{text(e.p["msg_id"]), text(looseObject(e.p["data_json"])["messageId"])}
			canonical := text(e.p["msg_id"])
			if strings.HasPrefix(canonical, source+":msg_") {
				id := strings.TrimPrefix(canonical, source+":")
				ids = append(ids, id, strings.TrimPrefix(id, "msg_"))
			}
			dataID := text(looseObject(e.p["data_json"])["id"])
			if canonical == source+":"+dataID && dataID != "" {
				ids = append(ids, dataID)
			}
			for _, id := range ids {
				if id != "" && len(id) <= 256 {
					hidden[nativeHubKey(message.ConversationID, source, message.TurnID, id)] = true
				}
			}
		}
	}
	return hidden
}
