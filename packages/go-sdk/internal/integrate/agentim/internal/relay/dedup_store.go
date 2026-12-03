package relay

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"time"
)

// DedupRecord contains only transport execution facts. Pending records protect
// uncertain execution after a crash; they must never be reclaimed by age alone.
type DedupRecord struct {
	Hash        string `json:"hash"`
	ClaimID     string `json:"claimId"`
	SessionID   string `json:"sessionId"`
	ExpiresAtMs int64  `json:"expiresAtMs"`
	Completed   bool   `json:"completed"`
	Response    []byte `json:"response,omitempty"`
}

// DedupStore is an optional durable inbound ledger, scoped to the authenticated
// install/account. Claim atomically inserts proposed or returns an existing
// record. Only COMPLETED records past ExpiresAtMs may be replaced/deleted.
// Complete must compare ClaimID and Hash atomically and reject a stale writer.
// Prune deletes at most limit expired completed records; it never deletes an
// uncertain claim. Errors fail closed: no handler runs without a durable claim.
type DedupStore interface {
	ClaimRelayDelivery(ctx context.Context, key string, proposed DedupRecord) (record DedupRecord, claimed bool, err error)
	CompleteRelayDelivery(ctx context.Context, key string, completed DedupRecord) error
	PruneRelayDeliveries(ctx context.Context, nowMs int64, limit int) error
}

func dedupKey(user, sender, delivery string) string {
	h := sha256.Sum256([]byte(user + "\x00" + sender + "\x00" + delivery))
	return hex.EncodeToString(h[:])
}

// claimDurable runs after the bounded slot is reserved, before the handler.
// The in-memory pending entry already excludes concurrent duplicate delivery.
func (m *inboundManager) claimDurable(gen *activeConn, entry *inboundEntry) bool {
	if m.c.cfg.DedupStore == nil || entry.ephemeral {
		return true
	}
	entry.dedupKey = dedupKey(gen.authUserID, entry.senderUserID, entry.deliveryID)
	entry.claimID = m.c.cfg.IDs.NewID()
	proposed := DedupRecord{Hash: entry.hash, ClaimID: entry.claimID, SessionID: entry.sessionID,
		ExpiresAtMs: entry.dedupExpiresAt.UnixMilli()}
	ctx, cancel := context.WithTimeout(gen.ctx, 5*time.Second)
	defer cancel()
	record, claimed, err := m.c.cfg.DedupStore.ClaimRelayDelivery(ctx, entry.dedupKey, proposed)
	if err != nil {
		m.c.reportError(&RelayError{Code: CodeStorageUnavailable, Message: "inbound dedup claim failed", RequestID: entry.requestID})
		return false
	}
	if claimed {
		return true
	}
	if record.Hash != entry.hash {
		m.c.reportError(errProtocol("durable delivery immutable content conflict"))
		return false
	}
	// Reusing a terminal response in the same authenticated connection is safe;
	// another session's frozen delivery must never be rebound or re-executed.
	if record.Completed && record.SessionID == gen.sessionID && len(record.Response) != 0 {
		_, _ = gen.writer.enqueue(record.Response, true, false)
	} else if !record.Completed {
		m.c.reportError(&RelayError{Code: CodeRequestStateLost, Message: "inbound execution is uncertain; replay suppressed", RequestID: entry.requestID})
	}
	return false
}

func (m *inboundManager) forget(entry *inboundEntry) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.entries[entry.deliveryID] != entry {
		return
	}
	delete(m.entries, entry.deliveryID)
	if entry.serverOnce {
		m.serverOnceEntries--
		// 新来源从未进入旧order，回收时无需反复扫描1024条旧来源历史。
		return
	}
	kept := m.order[:0]
	for _, id := range m.order {
		if id != entry.deliveryID {
			kept = append(kept, id)
		}
	}
	m.order = kept
}

// retire persists before removing completed entries from the hot map. A failed
// completion leaves both its durable uncertain claim and memory protection.
func (m *inboundManager) retire(entry *inboundEntry) {
	if entry.ephemeral {
		m.forget(entry)
		return
	}
	if m.c.cfg.DedupStore == nil {
		// 协商成功后由 IM 的不可逆投递抢占保护重试；仅保留正在执行/等待响应确认的条目。
		// 未协商的旧服务端继续维持原有保护，不能直接丢弃未过期记录。
		if entry.serverOnce {
			m.forget(entry)
		}
		return
	}
	m.mu.Lock()
	record := DedupRecord{Hash: entry.hash, ClaimID: entry.claimID, SessionID: entry.sessionID,
		ExpiresAtMs: entry.dedupExpiresAt.UnixMilli(), Completed: true, Response: append([]byte(nil), entry.response...)}
	m.mu.Unlock()
	// Cleanup is independent of a cancelled connection, but bounded.
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := m.c.cfg.DedupStore.CompleteRelayDelivery(ctx, entry.dedupKey, record); err != nil {
		m.c.reportError(&RelayError{Code: CodeStorageUnavailable, Message: "inbound dedup completion failed", RequestID: entry.requestID})
		// 磁盘 pending 继续保护进程重建后的未知执行；新模式同时由 IM 一次投递保护。
		// 完成登记短暂失败不能永久占满热容量，旧协议仍保留原有内存保护。
		if entry.serverOnce {
			m.forget(entry)
		}
		return
	}
	m.forget(entry)
	m.mu.Lock()
	m.pruneCount++
	prune := time.Since(m.lastPrune) >= time.Minute || m.pruneCount >= 128
	if prune {
		m.lastPrune = time.Now()
		m.pruneCount = 0
	}
	m.mu.Unlock()
	if prune {
		if err := m.c.cfg.DedupStore.PruneRelayDeliveries(ctx, time.Now().UnixMilli(), 256); err != nil {
			m.c.reportError(&RelayError{Code: CodeStorageUnavailable, Message: "inbound dedup pruning failed"})
		}
	}
}
