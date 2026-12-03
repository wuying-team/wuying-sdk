package com.aliyun.wuying.sdk.internal.admin;

import java.util.Objects;

/**
 * Cursor identity. {@code cursorNamespace} is supplied by the caller to separate administrators or
 * tenants; it is never derived from a token, and the SDK never moves cursors between namespaces.
 */
public final class CursorKey {

    private final String cursorNamespace;
    private final String targetUserId;
    private final String groupId;

    public CursorKey(String cursorNamespace, String targetUserId, String groupId) {
        if (AdminValues.isBlank(cursorNamespace)) {
            throw new IllegalArgumentException("cursorNamespace must not be blank");
        }
        if (AdminValues.isBlank(targetUserId)) {
            throw new IllegalArgumentException("targetUserId must not be blank");
        }
        if (AdminValues.isBlank(groupId)) {
            throw new IllegalArgumentException("groupId must not be blank");
        }
        this.cursorNamespace = cursorNamespace;
        this.targetUserId = targetUserId;
        this.groupId = groupId;
    }

    public String cursorNamespace() {
        return cursorNamespace;
    }

    public String targetUserId() {
        return targetUserId;
    }

    public String groupId() {
        return groupId;
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof CursorKey)) {
            return false;
        }
        CursorKey that = (CursorKey) other;
        return cursorNamespace.equals(that.cursorNamespace)
                && targetUserId.equals(that.targetUserId)
                && groupId.equals(that.groupId);
    }

    @Override
    public int hashCode() {
        return Objects.hash(cursorNamespace, targetUserId, groupId);
    }

    @Override
    public String toString() {
        return "CursorKey[cursorNamespace=" + cursorNamespace
                + ", targetUserId=" + targetUserId
                + ", groupId=" + groupId + "]";
    }
}
