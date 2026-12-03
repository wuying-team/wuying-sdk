package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.fasterxml.jackson.databind.JsonNode;

final class NativeAttachmentTime {
  static void check(JsonNode value) {
    // Gateway Attachment owns RFC3339Nano strings. Retain the legacy decimal ABI too.
    if (value.isTextual()
        && value
            .asText()
            .matches(
                "[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})")) {
      try {
        java.time.OffsetDateTime.parse(value.asText());
        return;
      } catch (java.time.DateTimeException invalid) {
        throw error("PROTOCOL_ERROR");
      }
    }
    uint(value);
  }
}
