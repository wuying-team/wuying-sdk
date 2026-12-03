package com.aliyun.wuying.sdk.internal.admin;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Objects;

/** Java 8 replacements for record compact-constructor helpers. */
final class AdminValues {

    private AdminValues() {
    }

    static boolean isBlank(String value) {
        if (value == null || value.isEmpty()) {
            return true;
        }
        for (int index = 0; index < value.length(); index++) {
            if (!Character.isWhitespace(value.charAt(index))) {
                return false;
            }
        }
        return true;
    }

    static <T> List<T> copyOf(List<T> values, String name) {
        Objects.requireNonNull(values, name);
        return Collections.unmodifiableList(new ArrayList<T>(values));
    }
}
