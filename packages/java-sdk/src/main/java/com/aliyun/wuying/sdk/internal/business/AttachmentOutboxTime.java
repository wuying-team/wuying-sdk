package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.fasterxml.jackson.databind.JsonNode;
import java.time.LocalDateTime;
import java.time.DateTimeException;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Validation only: the Gateway owns attachment RFC3339Nano strings and original bytes. */
final class AttachmentOutboxTime {
    private static final Pattern RFC3339_NANO = Pattern.compile(
            "([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\\.[0-9]{1,9})?)(Z|[+-]([0-9]{2}):([0-9]{2}))");
    private AttachmentOutboxTime() {}
    static void validate(JsonNode value) {
        if (value.isTextual() && value.textValue().length() <= 35) {
            Matcher match = RFC3339_NANO.matcher(value.textValue());
            if (match.matches()) {
                if (match.group(3) != null
                        && (Integer.parseInt(match.group(3)) > 23
                                || Integer.parseInt(match.group(4)) > 59)) {
                    throw error("PROTOCOL_ERROR");
                }
                try {
                    // No conversion or normalization; offsets through 23:59 retain RFC3339 syntax.
                    LocalDateTime.parse(match.group(1));
                    return;
                } catch (DateTimeException invalid) {
                    throw error("PROTOCOL_ERROR");
                }
            }
        }
        // Preserve the SDK's existing unsigned decimal ABI and error behavior.
        uint(value);
    }
}
