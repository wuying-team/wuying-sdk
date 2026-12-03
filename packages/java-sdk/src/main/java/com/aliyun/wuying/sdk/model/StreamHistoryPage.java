package com.aliyun.wuying.sdk.model;

import java.util.ArrayList;
import java.util.List;

/** Node-compatible explicit stream history: bound state and ordered replay packets. */
public final class StreamHistoryPage {
    public StreamState state;
    public List<StreamDeliveryPacket> records = new ArrayList<>();
    public String nextAfterSeq;
    public boolean more;
}
