package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import java.util.*;

final class NativeHubPrivacy {
  static String key(String root, String child, String turn, String item) {
    return Json.tree(Arrays.asList(root, child, turn, item)).toString();
  }

  static Set<String> keys(Projector.View view, List<Projector.Entry> rows) {
    Set<String> hidden = new HashSet<>();
    Map<String, JsonNode> bubbles = new HashMap<>();
    Map<String, List<Projector.Entry>> items = new HashMap<>();
    for (Projector.Entry e : rows) {
      if (!e.source().equals("store")) continue;
      if (e.type().equals("conversation_message"))
        bubbles.put(key(text(e.p, "conversation_id"), "", "", text(e.p, "id")), e.p);
      if (Projector.item(e.type()))
        items
            .computeIfAbsent(
                key(text(e.p, "conversation_id"), text(e.p, "turn_id"), "", ""),
                k -> new ArrayList<>())
            .add(e);
    }
    for (Message m : view.messages) {
      if (m.committedSummary == null || !m.committedSummary.path("contentRedacted").asBoolean())
        continue;
      JsonNode b = bubbles.get(key(m.conversationId, "", "", m.messageId));
      String child = text(b, "source_conversation_id"), first = "", last = "";
      if (child.isEmpty()) continue;
      List<Projector.Entry> span =
          items.getOrDefault(key(child, m.turnId, "", ""), Collections.emptyList());
      for (Projector.Entry e : span) {
        if (text(e.p, "msg_id").equals(text(b, "start_item_id"))) first = number(e.p, "position");
        if (text(e.p, "msg_id").equals(text(b, "end_item_id"))) last = number(e.p, "position");
      }
      if (first.isEmpty() || last.isEmpty()) continue;
      for (Projector.Entry e : span) {
        String pos = number(e.p, "position");
        if (compare(pos, first) < 0 || compare(pos, last) > 0) continue;
        String canonical = text(e.p, "msg_id"), dataId = text(parse(e.p.get("data_json")), "id");
        List<String> ids =
            new ArrayList<>(
                Arrays.asList(canonical, text(parse(e.p.get("data_json")), "messageId")));
        if (canonical.startsWith(child + ":msg_")) {
          String id = canonical.substring(child.length() + 1);
          ids.add(id);
          ids.add(id.substring(4));
        }
        if (!dataId.isEmpty() && canonical.equals(child + ":" + dataId)) ids.add(dataId);
        for (String id : ids)
          if (!id.isEmpty() && id.length() <= 256)
            hidden.add(key(m.conversationId, child, m.turnId, id));
      }
    }
    return hidden;
  }
}
