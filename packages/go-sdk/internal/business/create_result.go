package business

import m "github.com/aliyun/wuying-sdk-go/model"

func CreatedConversationResult(ref m.ConversationRef, keys []string, value any) (m.CreatedConversation, error) {
	out := m.CreatedConversation{ConversationRef: ref}
	v := obj(value)
	if obj(v["conversation"])["id"] != ref.ConversationID {
		return m.CreatedConversation{}, m.NewBusinessError("PROTOCOL_ERROR", "unknown")
	}
	if len(keys) == 0 {
		return out, nil
	}
	out.MappingState = "unknown"
	mappings := map[string]string{}
	for _, raw := range array(v["members"]) {
		p := obj(raw)
		id := text(p["id"])
		if p["role"] == "primary_receiver" || p["role"] == "coordinator" || p["memberRole"] == "primary_receiver" {
			out.CoordinatorMemberID = id
		}
		key := text(parseObject(p["agentCard"])["wuyingSdkClientMemberKey"])
		if key != "" && id != "" {
			if mappings[key] != "" {
				return m.CreatedConversation{}, m.NewBusinessError("PROTOCOL_ERROR", "unknown")
			}
			mappings[key] = id
		}
	}
	complete := true
	for _, key := range keys {
		if id := mappings[key]; id != "" {
			out.MemberMappings = append(out.MemberMappings, m.MemberMapping{ClientMemberKey: key, MemberID: id})
		} else {
			complete = false
		}
	}
	if complete {
		out.MappingState = "complete"
	}
	return out, nil
}
