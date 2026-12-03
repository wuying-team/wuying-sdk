package com.aliyun.wuying.demo;

import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.*;
import java.util.*;
import org.junit.jupiter.api.Test;

class NativeWireTest {
  @Test
  void absentInteractionExpiryIsOmittedButActualExpiryAndRequiredArraysArePreserved() {
    Interaction interaction = new Interaction();
    JsonNode empty = NativeWire.value(interaction);
    assertFalse(empty.has("expiresAt"));
    assertTrue(empty.path("questions").isArray());
    assertTrue(empty.path("options").isArray());
    interaction.expiresAt = "0";
    assertEquals("0", NativeWire.value(interaction).path("expiresAt").asText());
    interaction.expiresAt = "not-a-timestamp";
    assertEquals("not-a-timestamp", NativeWire.value(interaction).path("expiresAt").asText());
    Map<String, Object> raw = new LinkedHashMap<>();
    raw.put("expiresAt", "");
    assertTrue(NativeWire.value(raw).has("expiresAt"));
  }

  @Test
  void errorCodeMetadataIsBoundedAtUnifiedTransport() {
    assertEquals("rpc:-32603", NativeHost.safeRemoteCode("rpc:-32603"));
    assertNull(NativeHost.safeRemoteCode("private\nbody"));
    assertNull(NativeHost.safeRemoteCode(new String(new char[129]).replace('\0', 'a')));
    assertNull(NativeHost.safeRemoteCode("{\"private\":true}"));
    assertNull(NativeHost.safeRemoteCode(null));
  }

  @Test
  void cloudDtoUsesNodeFieldsWhilePayloadKeysRemainExact() {
    Agent agent = new Agent();
    agent.runtimeId = "runtime";
    agent.runtimeResourceInfo = new RuntimeResourceInfo();
    agent.runtimeResourceInfo.resourceId = "desktop";
    JsonNode wire = NativeWire.value(agent);
    assertEquals("runtime", wire.path("runtimeId").asText());
    assertEquals("desktop", wire.path("runtimeResourceInfo").path("resourceId").asText());
    Map<String, Object> raw = new LinkedHashMap<>();
    raw.put("private_key_is_exact", 1);
    assertTrue(NativeWire.value(raw).has("private_key_is_exact"));
  }
}
