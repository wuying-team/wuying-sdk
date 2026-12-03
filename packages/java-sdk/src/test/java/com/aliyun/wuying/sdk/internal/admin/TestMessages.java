package com.aliyun.wuying.sdk.internal.admin;

import java.nio.charset.StandardCharsets;

final class TestMessages {

    private TestMessages() {
    }

    static DurableMessage message(String groupId, long seq) {
        return new DurableMessage(
                groupId,
                seq,
                groupId + "-message-" + seq,
                ("payload-" + seq).getBytes(StandardCharsets.UTF_8));
    }
}
