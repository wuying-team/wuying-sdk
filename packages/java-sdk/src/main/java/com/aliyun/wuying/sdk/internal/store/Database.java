package com.aliyun.wuying.sdk.internal.store;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;
import java.nio.channels.*;
import java.nio.file.*;
import java.nio.file.attribute.*;
import java.sql.*;
import java.util.*;
import java.util.function.Function;

/** Sole owner of this installation's durable records, protected by an OS file lock. */
public final class Database implements JsonStore {
    private static final int APPLICATION = 0x5759534a;
    private Connection connection;
    private FileChannel lockChannel;
    private FileLock lock;
    private boolean closed;
    private boolean inTransaction;
    public Database(Path input) {
        try {
            Path path = input.toAbsolutePath().normalize(); Path parent = path.getParent();
            if (Files.getFileStore(parentOrExisting(parent)).supportsFileAttributeView("posix")) {
                Files.createDirectories(parent, PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")));
            } else { Files.createDirectories(parent); }
            parent = parent.toRealPath(); path = parent.resolve(path.getFileName());
            Path lockPath = parent.resolve(path.getFileName() + ".lock");
            if (Files.isSymbolicLink(path) || Files.isSymbolicLink(lockPath)) { throw unavailable(); }
            lockChannel = FileChannel.open(lockPath, StandardOpenOption.CREATE, StandardOpenOption.WRITE); restrict(lockPath, false);
            lock = lockChannel.tryLock(); if (lock == null) { throw unavailable(); }
            boolean fresh = !Files.exists(path) || Files.size(path) == 0;
            if (!Files.exists(path)) { Files.createFile(path); }
            restrict(path, false);
            connection = DriverManager.getConnection("jdbc:sqlite:" + path);
            try (Statement s = connection.createStatement()) {
                int app, version;
                try (ResultSet r = s.executeQuery("PRAGMA application_id")) { if (!r.next()) { throw unavailable(); } app = r.getInt(1); }
                try (ResultSet r = s.executeQuery("PRAGMA user_version")) { if (!r.next()) { throw unavailable(); } version = r.getInt(1); }
                if ((!fresh && app != APPLICATION) || (version != 0 && version != 1)) { throw unavailable(); }
                s.execute("PRAGMA busy_timeout=1000"); s.execute("PRAGMA journal_mode=WAL"); s.execute("PRAGMA synchronous=FULL");
                s.execute("PRAGMA foreign_keys=ON");
                connection.setAutoCommit(false);
                s.execute("CREATE TABLE IF NOT EXISTS records(scope TEXT NOT NULL,k TEXT NOT NULL,v BLOB NOT NULL,PRIMARY KEY(scope,k)) WITHOUT ROWID");
                s.execute("PRAGMA application_id=" + APPLICATION); s.execute("PRAGMA user_version=1"); connection.commit(); connection.setAutoCommit(true);
            }
            for (String suffix : new String[]{"-wal", "-shm"}) { Path p = Paths.get(path + suffix); if (Files.exists(p)) { restrict(p, false); } }
        } catch (Exception e) { closeQuietly(); throw unavailable(); }
    }
    private static Path parentOrExisting(Path p) { while (!Files.exists(p)) { p = p.getParent(); } return p; }
    private static void restrict(Path path, boolean directory) throws java.io.IOException {
        PosixFileAttributeView posix = Files.getFileAttributeView(path, PosixFileAttributeView.class);
        if (posix != null) { posix.setPermissions(PosixFilePermissions.fromString(directory ? "rwx------" : "rw-------")); return; }
        AclFileAttributeView acl = Files.getFileAttributeView(path, AclFileAttributeView.class);
        if (acl != null) {
            AclEntry entry = AclEntry.newBuilder().setType(AclEntryType.ALLOW).setPrincipal(Files.getOwner(path))
                    .setPermissions(EnumSet.allOf(AclEntryPermission.class)).build(); acl.setAcl(Collections.singletonList(entry));
        }
    }
    public synchronized <T> T transaction(CallContext ctx, Function<JsonStore.Tx,T> work) {
        if (closed || inTransaction) { throw unavailable(); } if (ctx != null) { ctx.check(false); }
        inTransaction = true; Tx transaction = new Tx();
        try {
            connection.setAutoCommit(false); T result = work.apply(transaction); if (ctx != null) { ctx.check(false); }
            connection.commit(); return result;
        } catch (Exception e) {
            try { connection.rollback(); } catch (SQLException ignored) { }
            if (e instanceof BusinessException) { throw (BusinessException) e; } throw unavailable();
        } finally { transaction.active = false; inTransaction = false; try { connection.setAutoCommit(true); } catch (SQLException ignored) { } }
    }
    public JsonNode get(String scope, String key) { return transaction(null, tx -> tx.get(scope, key)); }
    public void put(String scope, String key, JsonNode value) { transaction(null, tx -> { tx.put(scope, key, value); return null; }); }
    public Map<String,JsonNode> scan(String scope, String prefix) { return transaction(null, tx -> tx.scan(scope, prefix)); }
    public String instance(String scope) {
        return transaction(null, tx -> {
            JsonNode prior = tx.get(scope, "instanceId"); if (prior != null) { return prior.asText(); }
            String id = UUID.randomUUID().toString(); tx.put(scope, "instanceId", Json.tree(id)); return id;
        });
    }
    public final class Tx implements JsonStore.Tx {
        private boolean active = true;
        private Tx() { }
        private void check() { if (!active || !Thread.holdsLock(Database.this)) { throw unavailable(); } }
        public JsonNode get(String scope, String key) {
            check();
            try (PreparedStatement s = connection.prepareStatement("SELECT v FROM records WHERE scope=? AND k=?")) {
                s.setString(1, scope); s.setString(2, key); try (ResultSet r = s.executeQuery()) { return r.next() ? Json.parse(r.getBytes(1)) : null; }
            } catch (SQLException e) { throw unavailable(); }
        }
        public void put(String scope, String key, JsonNode value) {
            check();
            try (PreparedStatement s = connection.prepareStatement("INSERT INTO records(scope,k,v) VALUES(?,?,?) ON CONFLICT(scope,k) DO UPDATE SET v=excluded.v")) {
                s.setString(1, scope); s.setString(2, key); s.setBytes(3, Json.bytes(value)); s.executeUpdate();
            } catch (SQLException e) { throw unavailable(); }
        }
        public void remove(String scope, String key) {
            check();
            try (PreparedStatement s = connection.prepareStatement("DELETE FROM records WHERE scope=? AND k=?")) { s.setString(1, scope); s.setString(2, key); s.executeUpdate(); }
            catch (SQLException e) { throw unavailable(); }
        }
        public Map<String,JsonNode> scan(String scope, String prefix) {
            check();
            Map<String,JsonNode> result = new LinkedHashMap<>();
            try (PreparedStatement s = connection.prepareStatement("SELECT k,v FROM records WHERE scope=? AND substr(k,1,?)=? ORDER BY k COLLATE BINARY")) {
                s.setString(1, scope); s.setInt(2, prefix.codePointCount(0, prefix.length())); s.setString(3, prefix);
                try (ResultSet r = s.executeQuery()) { while (r.next()) { result.put(r.getString(1), Json.parse(r.getBytes(2))); } } return result;
            } catch (SQLException e) { throw unavailable(); }
        }
        public void removePrefix(String scope, String prefix) { for (String key : scan(scope, prefix).keySet()) { remove(scope, key); } }
    }
    private static BusinessException unavailable() { return new BusinessException("STORAGE_UNAVAILABLE", "not_started"); }
    private void closeQuietly() {
        try { if (connection != null) { connection.close(); } } catch (Exception ignored) { }
        try { if (lock != null) { lock.release(); } } catch (Exception ignored) { }
        try { if (lockChannel != null) { lockChannel.close(); } } catch (Exception ignored) { }
    }
    @Override public synchronized void close() { if (!closed) { closed = true; closeQuietly(); } }
}
