package com.aliyun.wuying.sdk.internal.admin;

import java.util.List;
import java.util.Objects;

/**
 * One server page. A partial page or authorization failure is never converted into "complete".
 *
 * @param <T> item type
 */
public final class AdminPage<T> {

    private final List<T> items;
    private final String nextCursor;
    private final boolean hasMore;

    /**
     * @param items page items
     * @param nextCursor opaque server cursor, {@code null} when there is no next page
     * @param hasMore whether another page exists
     */
    public AdminPage(List<T> items, String nextCursor, boolean hasMore) {
        this.items = AdminValues.copyOf(items, "items");
        if (hasMore && AdminValues.isBlank(nextCursor)) {
            throw new IllegalArgumentException("hasMore pages require a non-blank nextCursor");
        }
        this.nextCursor = nextCursor;
        this.hasMore = hasMore;
    }

    public List<T> items() {
        return items;
    }

    public String nextCursor() {
        return nextCursor;
    }

    public boolean hasMore() {
        return hasMore;
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof AdminPage<?>)) {
            return false;
        }
        AdminPage<?> that = (AdminPage<?>) other;
        return hasMore == that.hasMore
                && items.equals(that.items)
                && Objects.equals(nextCursor, that.nextCursor);
    }

    @Override
    public int hashCode() {
        return Objects.hash(items, nextCursor, hasMore);
    }

    @Override
    public String toString() {
        return "AdminPage[items=" + items
                + ", nextCursor=" + nextCursor
                + ", hasMore=" + hasMore + "]";
    }
}
