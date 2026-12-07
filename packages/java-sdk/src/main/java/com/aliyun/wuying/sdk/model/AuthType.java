package com.aliyun.wuying.sdk.model;
/** Ordinary user authentication entry, preserving Node numeric values. */
public enum AuthType {
    AuthCode(1), LoginToken(2);
    private final int value;
    AuthType(int value) { this.value = value; }
    public int getValue() { return value; }
}
