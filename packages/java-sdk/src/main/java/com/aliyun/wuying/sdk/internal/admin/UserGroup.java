package com.aliyun.wuying.sdk.internal.admin;

import java.util.Objects;

/**
 * A new-link virtual group associated with {@code targetUserId}, including closed groups and
 * historical associations. Each single-group operation keeps both identifiers.
 */
public final class UserGroup {

    private final String targetUserId;
    private final String groupId;
    private final GroupState groupState;
    private final AssociationState associationState;
    private final GroupReadScope readScope;

    public UserGroup(
            String targetUserId,
            String groupId,
            GroupState groupState,
            AssociationState associationState,
            GroupReadScope readScope) {
        if (AdminValues.isBlank(targetUserId)) {
            throw new IllegalArgumentException("targetUserId must not be blank");
        }
        GroupIds.requireVirtualGroup(groupId);
        this.targetUserId = targetUserId;
        this.groupId = groupId;
        this.groupState = Objects.requireNonNull(groupState, "groupState");
        this.associationState = Objects.requireNonNull(associationState, "associationState");
        this.readScope = Objects.requireNonNull(readScope, "readScope");
    }

    public String targetUserId() {
        return targetUserId;
    }

    public String groupId() {
        return groupId;
    }

    public GroupState groupState() {
        return groupState;
    }

    public AssociationState associationState() {
        return associationState;
    }

    public GroupReadScope readScope() {
        return readScope;
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof UserGroup)) {
            return false;
        }
        UserGroup that = (UserGroup) other;
        return targetUserId.equals(that.targetUserId)
                && groupId.equals(that.groupId)
                && groupState == that.groupState
                && associationState == that.associationState
                && readScope.equals(that.readScope);
    }

    @Override
    public int hashCode() {
        return Objects.hash(targetUserId, groupId, groupState, associationState, readScope);
    }

    @Override
    public String toString() {
        return "UserGroup[targetUserId=" + targetUserId
                + ", groupId=" + groupId
                + ", groupState=" + groupState
                + ", associationState=" + associationState
                + ", readScope=" + readScope + "]";
    }
}
