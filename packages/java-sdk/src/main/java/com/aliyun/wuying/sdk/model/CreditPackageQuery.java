package com.aliyun.wuying.sdk.model;

/** Node CreditPackageQuery binding. Billing IDs are explicit; omitted fillAgent defaults to true. */
public final class CreditPackageQuery extends DescribeCreditPackageAgentsRequest {
    public CreditPackageQuery() { fillAgent = true; }

    // Include false while freezing this subtype: its constructor intentionally defaults to true.
    @com.fasterxml.jackson.annotation.JsonProperty("fill_agent")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.ALWAYS)
    public boolean isFillAgent() { return fillAgent; }
}
