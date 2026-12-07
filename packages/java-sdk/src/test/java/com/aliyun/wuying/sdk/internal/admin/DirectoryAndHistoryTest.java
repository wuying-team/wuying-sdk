package com.aliyun.wuying.sdk.internal.admin;

import static com.aliyun.wuying.sdk.internal.admin.TestMessages.message;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.stream.Collectors;
import java.util.stream.LongStream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class DirectoryAndHistoryTest {

    private FakeAdminTransport transport;
    private MemoryCursorStore cursorStore;
    private AdminImClient client;

    @BeforeEach
    void setUp() {
        transport = new FakeAdminTransport();
        cursorStore = new MemoryCursorStore();
        client = AdminImClient.builder()
                .transport(transport)
                .tokenProvider(() -> AdminToken.of("unit-test-token"))
                .cursorStore("admin-test-ns", cursorStore)
                .build();
    }

    @AfterEach
    void tearDown() {
        client.close();
    }

    @Test
    void constructionAndDirectoryCallsDoNotOpenMessageConnection() {
        transport.authorizedUsers = Arrays.asList(
                new AuthorizedUser("u1", AuthorizationState.CURRENT),
                new AuthorizedUser("u2", AuthorizationState.HISTORICAL));
        transport.groups = Arrays.asList(
                new UserGroup(
                        "u1",
                        "agv_open",
                        GroupState.ACTIVE,
                        AssociationState.CURRENT,
                        GroupReadScope.prefixThrough(10)),
                new UserGroup(
                        "u1",
                        "agv_closed",
                        GroupState.CLOSED,
                        AssociationState.HISTORICAL,
                        GroupReadScope.prefixThrough(20)),
                new UserGroup(
                        "u2",
                        "agv_closed",
                        GroupState.CLOSED,
                        AssociationState.HISTORICAL,
                        GroupReadScope.prefixThrough(20)));

        AdminPage<AuthorizedUser> firstUsers = client.listAuthorizedUsers(null, 1);
        assertEquals(
                Collections.singletonList("u1"),
                firstUsers.items().stream()
                        .map(AuthorizedUser::userId)
                        .collect(Collectors.toList()));
        assertTrue(firstUsers.hasMore());
        assertEquals("1", firstUsers.nextCursor());

        AdminPage<AuthorizedUser> secondUsers =
                client.listAuthorizedUsers(firstUsers.nextCursor(), 1);
        assertEquals(
                Collections.singletonList("u2"),
                secondUsers.items().stream()
                        .map(AuthorizedUser::userId)
                        .collect(Collectors.toList()));
        assertFalse(secondUsers.hasMore());
        assertNull(secondUsers.nextCursor());

        AdminPage<UserGroup> groups = client.listGroups("u1", null, 10);
        assertEquals(2, groups.items().size());
        assertTrue(groups.items().stream()
                .anyMatch(group -> group.groupState() == GroupState.CLOSED
                        && group.associationState() == AssociationState.HISTORICAL));
        assertEquals(
                20,
                client.getGroup("u1", "agv_closed")
                        .readScope()
                        .readableRanges()
                        .get(0)
                        .toSeq());

        assertEquals(0, transport.openCount("agv_open"));
        assertEquals(0, transport.openCount("agv_closed"));
        assertTrue(transport.backfillRequests.isEmpty());
        assertTrue(transport.historyQueries.isEmpty());
        assertNull(transport.latest("agv_open"));
    }

    @Test
    void fixedSnapshotPaginationUsesPinnedUpperBound() {
        String targetUserId = "u1";
        String groupId = "agv_history";
        transport.historyResponder = query -> {
            if (query.pinnedSnapshot() == null) {
                return new HistoryPage(
                        new HistorySnapshot(groupId, "snap-1", 70),
                        Arrays.asList(
                                message(groupId, 61),
                                message(groupId, 62),
                                message(groupId, 63),
                                message(groupId, 64),
                                message(groupId, 65)),
                        65,
                        true);
            }
            return new HistoryPage(
                    query.pinnedSnapshot(),
                    Arrays.asList(
                            message(groupId, 66),
                            message(groupId, 67),
                            message(groupId, 68),
                            message(groupId, 69),
                            message(groupId, 70)),
                    70,
                    false);
        };

        HistoryPage first = client.exportHistory(
                new HistoryQuery(targetUserId, groupId, null, 60, 5));
        assertEquals(new HistorySnapshot(groupId, "snap-1", 70), first.snapshot());
        assertTrue(first.more());

        HistoryPage second = client.exportHistory(new HistoryQuery(
                targetUserId, groupId, first.snapshot(), first.nextAfterSeq(), 5));
        assertEquals(first.snapshot(), second.snapshot());
        assertFalse(second.more());
        assertEquals(
                Arrays.asList(66L, 67L, 68L, 69L, 70L),
                second.messages().stream()
                        .map(DurableMessage::seq)
                        .collect(Collectors.toList()));
        assertEquals(first.snapshot(), transport.historyQueries.get(1).pinnedSnapshot());
    }

    @Test
    void transferCutoffIsNotExpandedBySdkOnContinuation() {
        String targetUserId = "u1";
        String groupId = "agv_transfer";
        transport.historyResponder = query -> {
            if (query.pinnedSnapshot() == null) {
                return new HistoryPage(
                        new HistorySnapshot(groupId, "snap-before-transfer", 70),
                        Arrays.asList(message(groupId, 61), message(groupId, 62)),
                        62,
                        true);
            }
            return new HistoryPage(
                    new HistorySnapshot(groupId, "snap-before-transfer", 100),
                    Collections.singletonList(message(groupId, 63)),
                    63,
                    false);
        };

        HistoryPage first = client.exportHistory(
                new HistoryQuery(targetUserId, groupId, null, 60, 5));
        assertEquals(70, first.snapshot().maxSeq());

        AdminSdkException failure = assertThrows(
                AdminSdkException.class,
                () -> client.exportHistory(new HistoryQuery(
                        targetUserId, groupId, first.snapshot(), first.nextAfterSeq(), 5)));
        assertEquals(AdminSdkException.ErrorCode.HISTORY_SNAPSHOT_MISMATCH, failure.code());
    }

    @Test
    void serverMergedReadUpperBoundIsNotReducedToOneAssociatedUser() {
        String groupId = "agv_merged_scope";
        transport.authorizedUsers = Arrays.asList(
                new AuthorizedUser("u1", AuthorizationState.CURRENT),
                new AuthorizedUser("u2", AuthorizationState.CURRENT));
        transport.groups = Arrays.asList(
                new UserGroup(
                        "u1",
                        groupId,
                        GroupState.ACTIVE,
                        AssociationState.CURRENT,
                        GroupReadScope.prefixThrough(50)),
                new UserGroup(
                        "u2",
                        groupId,
                        GroupState.ACTIVE,
                        AssociationState.CURRENT,
                        GroupReadScope.prefixThrough(80)));
        transport.historyResponder = query -> new HistoryPage(
                new HistorySnapshot(groupId, "snap-server-merged", 80),
                LongStream.rangeClosed(60, 80)
                        .mapToObj(seq -> message(groupId, seq))
                        .collect(Collectors.toList()),
                80,
                false);

        client.listGroups("u1", null, 10);
        client.listGroups("u2", null, 10);

        HistoryPage page = client.exportHistory(
                new HistoryQuery("u1", groupId, null, 59, 30));
        assertEquals(80, page.snapshot().maxSeq());
        assertEquals(21, page.messages().size());
        assertEquals(60L, page.messages().get(0).seq());
        assertEquals(80L, page.messages().get(page.messages().size() - 1).seq());
    }

    @Test
    void historyPageWithMissingSequenceIsRejected() {
        String groupId = "agv_missing_seq";
        transport.historyResponder = query -> new HistoryPage(
                new HistorySnapshot(groupId, "snap-gap", 5),
                Arrays.asList(message(groupId, 1), message(groupId, 2), message(groupId, 4)),
                4,
                false);

        AdminSdkException failure = assertThrows(
                AdminSdkException.class,
                () -> client.exportHistory(new HistoryQuery("u1", groupId, null, 0, 10)));

        assertEquals(AdminSdkException.ErrorCode.HISTORY_PAGE_VIOLATION, failure.code());
        assertTrue(failure.getMessage().contains("sequence gap"));
    }

    @Test
    void firstHistoryPageMustStartAtAfterSeqPlusOne() {
        String groupId = "agv_first_jump";
        transport.historyResponder = query -> new HistoryPage(
                new HistorySnapshot(groupId, "snap-first-jump", 5),
                Arrays.asList(message(groupId, 2), message(groupId, 3)),
                3,
                false);

        AdminSdkException failure = assertThrows(
                AdminSdkException.class,
                () -> client.exportHistory(new HistoryQuery("u1", groupId, null, 0, 10)));

        assertEquals(AdminSdkException.ErrorCode.HISTORY_PAGE_VIOLATION, failure.code());
    }

    @Test
    void historyCursorMustNotSkipLastReturnedSequence() {
        String groupId = "agv_cursor_skip";
        transport.historyResponder = query -> new HistoryPage(
                new HistorySnapshot(groupId, "snap-cursor-skip", 5),
                Arrays.asList(message(groupId, 1), message(groupId, 2)),
                5,
                true);

        AdminSdkException failure = assertThrows(
                AdminSdkException.class,
                () -> client.exportHistory(new HistoryQuery("u1", groupId, null, 0, 10)));

        assertEquals(AdminSdkException.ErrorCode.HISTORY_PAGE_VIOLATION, failure.code());
    }

    @Test
    void nonEmptyFinalPageMustReachSnapshotUpperBound() {
        String groupId = "agv_short_final_page";
        transport.historyResponder = query -> new HistoryPage(
                new HistorySnapshot(groupId, "snap-short-final", 5),
                Arrays.asList(message(groupId, 1), message(groupId, 2)),
                2,
                false);

        AdminSdkException failure = assertThrows(
                AdminSdkException.class,
                () -> client.exportHistory(new HistoryQuery("u1", groupId, null, 0, 10)));

        assertEquals(AdminSdkException.ErrorCode.HISTORY_PAGE_VIOLATION, failure.code());
    }

    @Test
    void emptyPageBeforeSnapshotUpperBoundIsRejected() {
        String groupId = "agv_empty_early";
        transport.historyResponder = query -> new HistoryPage(
                new HistorySnapshot(groupId, "snap-empty-early", 5),
                Collections.<DurableMessage>emptyList(),
                0,
                false);

        AdminSdkException failure = assertThrows(
                AdminSdkException.class,
                () -> client.exportHistory(new HistoryQuery("u1", groupId, null, 0, 10)));

        assertEquals(AdminSdkException.ErrorCode.HISTORY_PAGE_VIOLATION, failure.code());
    }

    @Test
    void emptyPageAtSnapshotUpperBoundCompletes() {
        String groupId = "agv_empty_complete";
        transport.historyResponder = query -> new HistoryPage(
                new HistorySnapshot(groupId, "snap-empty-complete", 5),
                Collections.<DurableMessage>emptyList(),
                5,
                false);

        HistoryPage page = client.exportHistory(
                new HistoryQuery("u1", groupId, null, 5, 10));

        assertTrue(page.messages().isEmpty());
        assertFalse(page.more());
        assertEquals(5L, page.nextAfterSeq());
    }

    @Test
    void historyStorageFailureIsNotConvertedToEmptyPage() {
        String groupId = "agv_storage_failure";
        transport.historyResponder = query -> {
            throw new AdminSdkException(
                    AdminSdkException.ErrorCode.TRANSPORT_ERROR,
                    "history storage unavailable",
                    true);
        };

        AdminSdkException failure = assertThrows(
                AdminSdkException.class,
                () -> client.exportHistory(new HistoryQuery("u1", groupId, null, 0, 10)));

        assertEquals(AdminSdkException.ErrorCode.TRANSPORT_ERROR, failure.code());
    }

    @Test
    void tokenStringFormIsRedacted() {
        assertFalse(AdminToken.of("super-secret-token").toString().contains("super-secret-token"));
    }
}
