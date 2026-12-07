package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.model.Projection;

/** Only the SDK's fully loaded, current authorized directory is a complete identity source. */
final class NativeAgentCatalog {
  static Projection projection(BusinessService.Target target, boolean current) {
    if (!current
        || target.controlGeneration == 0
        || !target.agentsLoaded
        || target.agents == null
        || !target.agents.isArray()) {
      throw error("SYNC_NOT_READY");
    }
    return BusinessService.projection(
        "ready", "complete", target.installation, hash(target.agents));
  }

  private NativeAgentCatalog() {}
}
