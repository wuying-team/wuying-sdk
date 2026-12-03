package com.aliyun.wuying.sdk.internal.business;

import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.fasterxml.jackson.databind.JsonNode;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;

/** Derived test resources from the repository's single testdata owner. */
final class ToolActivityFixtures {
    private ToolActivityFixtures() {}

    static JsonNode read(String name) throws IOException {
        try (InputStream input = ToolActivityFixtures.class.getResourceAsStream("/live-process/" + name)) {
            if (input == null) throw new IOException("Missing tool activity fixture: " + name);
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            int count;
            while ((count = input.read(buffer)) != -1) bytes.write(buffer, 0, count);
            return Json.parse(bytes.toByteArray());
        }
    }
}
