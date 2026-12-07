package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.model.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.math.BigInteger;
import java.time.OffsetDateTime;

/** Recovered owner details use the same flat request envelope as public Hub facts. */
final class NativeRecoveredInteraction {
  static ObjectNode request(JsonNode raw, ObjectNode props, String kind) {
    ObjectNode result = props.deepCopy();
    result.put("requestId", text(raw, "id"));
    result.put("kind", kind);
    for (String name : new String[] {"expiresAtMs", "expiresAt"}) {
      if (raw.hasNonNull(name)) checkExpiry(raw.get(name));
      if (props.hasNonNull(name)) checkExpiry(props.get(name));
    }
    if (raw.hasNonNull("expiresAtMs")) result.set("expiresAtMs", raw.get("expiresAtMs"));
    return result;
  }

  private static void checkExpiry(JsonNode value) {
    String text = value.asText();
    if ((value.isIntegralNumber() || value.isTextual()) && text.matches("0|[1-9][0-9]{0,15}")) {
      if (new BigInteger(text).compareTo(new BigInteger("9007199254740991")) <= 0) return;
      throw error("PROTOCOL_ERROR");
    }
    if (value.isTextual() && !text.isEmpty() && text.length() <= 64) {
      try {
        long millis = OffsetDateTime.parse(text).toInstant().toEpochMilli();
        if (millis >= 0 && millis <= 9007199254740991L) return;
      } catch (RuntimeException invalid) {
        // Explicit invalid expiry must never turn into an absent deadline.
      }
    }
    throw error("PROTOCOL_ERROR");
  }

  static boolean expiryValid(JsonNode props) {
    try {
      for (String name : new String[] {"expiresAtMs", "expiresAt"})
        if (props.hasNonNull(name)) checkExpiry(props.get(name));
      return true;
    } catch (BusinessException invalid) {
      return false;
    }
  }

  private NativeRecoveredInteraction() {}
}
