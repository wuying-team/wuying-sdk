package com.aliyun.wuying.sdk.internal.store;

import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.BusinessException;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import java.nio.file.*;
import java.sql.*;
import static org.junit.jupiter.api.Assertions.*;

class DatabaseTest {
    @TempDir Path dir;
    @Test void exclusiveLockRollbackReopenAndExactUnsignedValue() {
        Path path = dir.resolve("state.db"); String id;
        try (Database db = new Database(path)) {
            assertThrows(BusinessException.class, () -> new Database(path)); id = db.instance("account-a");
            db.put("account-a", "uint64", Json.tree("18446744073709551615"));
            assertThrows(IllegalStateException.class, () -> { throw new IllegalStateException(); });
            assertThrows(BusinessException.class, () -> db.transaction(null, tx -> { tx.put("account-a", "rollback", Json.tree(true)); throw new IllegalStateException(); }));
            assertNull(db.get("account-a", "rollback")); assertNull(db.get("account-b", "uint64"));
            assertThrows(BusinessException.class, () -> db.transaction(null, tx -> db.get("account-a", "uint64")));
        }
        try (Database db = new Database(path)) { assertEquals(id, db.instance("account-a")); assertEquals("18446744073709551615", db.get("account-a", "uint64").asText()); }
    }
    @Test void refusesForeignSchemaWithoutDeletingIt() throws Exception {
        Path path = dir.resolve("foreign.db");
        try (Connection db = DriverManager.getConnection("jdbc:sqlite:" + path); Statement s = db.createStatement()) { s.execute("CREATE TABLE foreign_data(value TEXT)"); s.execute("INSERT INTO foreign_data VALUES('keep')"); }
        assertThrows(BusinessException.class, () -> new Database(path));
        try (Connection db = DriverManager.getConnection("jdbc:sqlite:" + path); Statement s = db.createStatement(); ResultSet r = s.executeQuery("SELECT value FROM foreign_data")) { assertTrue(r.next()); assertEquals("keep", r.getString(1)); }
    }
    @Test void scopeAndPrefixAreExactAndTransactionCannotEscape() {
        try (Database db = new Database(dir.resolve("prefix.db"))) {
            db.put("a", "group/%_1", Json.tree(1)); db.put("a", "group/other", Json.tree(2)); db.put("A", "group/%_1", Json.tree(3));
            assertEquals(1, db.scan("a", "group/%_").size());
            JsonStore.Tx escaped = db.transaction(null, tx -> tx);
            assertThrows(BusinessException.class, () -> escaped.put("a", "escaped", Json.tree(1)));
        }
    }
}
