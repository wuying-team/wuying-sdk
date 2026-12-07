package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import java.util.*;

final class NativeUserInput {
  static void apply(Message m, JsonNode bubble, List<Projector.Entry> rows) {
    if (!m.sender.memberId.equals("__user__") || bubble == null) return;
    String owner = text(bubble, "source_conversation_id"), first = "", last = "";
    if (owner.isEmpty()) return;
    List<Projector.Entry> source = new ArrayList<>();
    for (Projector.Entry e : rows) {
      if (!e.source().equals("store")
          || !Projector.item(e.type())
          || !text(e.p, "conversation_id").equals(owner)
          || !text(e.p, "turn_id").equals(m.turnId)) continue;
      String root = text(e.p, "root_conversation_id");
      if (root.isEmpty()) root = text(e.row, "RootConversationID");
      if (root.isEmpty()) root = owner;
      if (!root.equals(m.conversationId)) continue;
      source.add(e);
      if (text(e.p, "msg_id").equals(text(bubble, "start_item_id")))
        first = number(e.p, "position");
      if (text(e.p, "msg_id").equals(text(bubble, "end_item_id"))) last = number(e.p, "position");
    }
    if (first.isEmpty() || last.isEmpty() || compare(first, last) > 0) return;
    List<Projector.Entry> input = new ArrayList<>();
    for (Projector.Entry e : source)
      if (text(e.p, "kind").equals("user_message")
          && compare(number(e.p, "position"), first) >= 0
          && compare(number(e.p, "position"), last) <= 0) input.add(e);
    if (input.isEmpty()) return;
    input.sort((a, b) -> compare(number(a.p, "position"), number(b.p, "position")));
    List<Block> blocks = new ArrayList<>();
    String previous = "";
    for (Projector.Entry e : input) {
      String pos = number(e.p, "position");
      if (pos.equals(previous)) return;
      previous = pos;
      JsonNode body = parse(e.p.get("data_json"));
      if (body.path("contentRedacted").asBoolean() || !body.path("inputParts").isArray()) return;
      for (JsonNode part : body.path("inputParts")) {
        Block b = new Block();
        if (text(part, "type").equals("text") && part.path("text").isTextual()) {
          b.kind = "text";
          b.text = part.path("text").asText();
        } else if (text(part, "type").equals("attachment")
            && !text(part, "attachmentId").isEmpty()
            && !text(part, "name").isEmpty()) {
          b.kind = "attachment";
          b.attachmentId = text(part, "attachmentId");
          b.name = text(part, "name");
          b.mime = text(part, "mime");
        } else return;
        blocks.add(b);
      }
      if (input.size() == 1
          && text(bubble, "start_item_id").equals(text(bubble, "end_item_id"))
          && text(e.p, "status").equals("completed"))
        m.controlInputMessageId = text(body, "messageId");
    }
    m.inputBlocks = blocks;
  }
}
