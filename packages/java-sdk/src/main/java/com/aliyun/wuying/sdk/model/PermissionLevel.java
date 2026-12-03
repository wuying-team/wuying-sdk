package com.aliyun.wuying.sdk.model;
/** The ordinary credential conveys user authentication, never administrator authority. */
public enum PermissionLevel {
    User(2);
    private final int value;
    PermissionLevel(int value) { this.value = value; }
    public int getValue() { return value; }
}
