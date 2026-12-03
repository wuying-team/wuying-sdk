package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.internal.transport.Messaging;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;

final class NativeConversationScope {
  static boolean current(Messaging messages, JsonNode group) {
    if (group == null) return false;
    for (GroupSyncState state : messages.groupStates())
      if (state.groupId.equals(text(group, "groupId")))
        return state.membershipGeneration.toString().equals(text(group, "membershipGeneration"))
            && state.conversationId.equals(text(group, "conversationId"))
            && state.controllerUserId.equals(text(group, "controllerUserId"));
    return false;
  }

  static void project(Projector.View view, Messaging messages, JsonNode group) {
    view.projection.coverage = "partial";
    for (GroupSyncState state : messages.groupStates())
      if (state.groupId.equals(text(group, "groupId")) && current(messages, group)) {
        view.projection.phase = state.state.equals("ready") ? "ready" : "initializing";
        if (state.state.equals("ready")) view.projection.coverage = "complete";
        return;
      }
    view.projection.phase = "initializing";
  }
}
