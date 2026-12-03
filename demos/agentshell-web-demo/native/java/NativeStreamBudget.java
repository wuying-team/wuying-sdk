package com.aliyun.wuying.sdk.manager;

import com.aliyun.wuying.sdk.CallContext;
import java.time.Duration;

final class NativeStreamBudget {
  static CallContext context(CallContext parent) {
    return parent.child(Duration.ofHours(1));
  }
}
