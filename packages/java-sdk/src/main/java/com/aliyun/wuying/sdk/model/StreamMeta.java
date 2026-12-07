package com.aliyun.wuying.sdk.model;

/** Opaque replay packet metadata; seq and time preserve decimal wire precision. */
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public final class StreamMeta {
    public String id, phase, seq, issuedAtMs;
}
