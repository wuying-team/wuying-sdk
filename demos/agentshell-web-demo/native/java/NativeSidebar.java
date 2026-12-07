package com.aliyun.wuying.sdk.internal.business;

import com.aliyun.wuying.sdk.model.*;

final class NativeSidebar {
  static boolean matches(Conversation row, SidebarFilter r) {
    if (r.appConversationOnlyAgentIds != null)
      for (String id : r.appConversationOnlyAgentIds) {
        if (id != null && id.trim().equalsIgnoreCase(row.agentId == null ? "" : row.agentId.trim()))
          return row.conversationId.matches(
              "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}");
      }
    return true;
  }
}
