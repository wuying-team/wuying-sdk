package com.aliyun.wuying.sdk.internal.admin;

import java.util.Objects;

public final class AuthorizedUser {

    private final String userId;
    private final AuthorizationState state;

    public AuthorizedUser(String userId, AuthorizationState state) {
        if (AdminValues.isBlank(userId)) {
            throw new IllegalArgumentException("userId must not be blank");
        }
        this.userId = userId;
        this.state = Objects.requireNonNull(state, "state");
    }

    public String userId() {
        return userId;
    }

    public AuthorizationState state() {
        return state;
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof AuthorizedUser)) {
            return false;
        }
        AuthorizedUser that = (AuthorizedUser) other;
        return userId.equals(that.userId) && state == that.state;
    }

    @Override
    public int hashCode() {
        return Objects.hash(userId, state);
    }

    @Override
    public String toString() {
        return "AuthorizedUser[userId=" + userId + ", state=" + state + "]";
    }
}
