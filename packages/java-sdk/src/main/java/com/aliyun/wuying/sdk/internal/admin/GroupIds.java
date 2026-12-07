package com.aliyun.wuying.sdk.internal.admin;

/**
 * Local shape guard for the J0 new-link namespace: an {@code agv_} prefix followed by a non-empty
 * suffix. This is routing/shape validation only, not authentication; the IM service remains the
 * authority for group type, schema, association and permissions.
 */
final class GroupIds {

    private static final String VIRTUAL_GROUP_PREFIX = "agv_";

    private GroupIds() {
    }

    static boolean isVirtualGroup(String groupId) {
        return groupId != null
                && groupId.startsWith(VIRTUAL_GROUP_PREFIX)
                && groupId.length() > VIRTUAL_GROUP_PREFIX.length();
    }

    static void requireVirtualGroup(String groupId) {
        if (AdminValues.isBlank(groupId)) {
            throw new IllegalArgumentException("groupId must not be blank");
        }
        if (!isVirtualGroup(groupId)) {
            throw new IllegalArgumentException(
                    "groupId must be a new-link agv_ virtual group id: " + groupId);
        }
    }
}
