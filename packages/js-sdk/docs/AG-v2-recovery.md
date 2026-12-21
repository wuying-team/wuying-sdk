# AG v2 Store recovery compatibility

The internal receiver accepts `gateway.outbox.agmessage.v2.recovery` alongside v1 outbox rows, batches and chunks. This adds no public Client, Manager or CLI methods.

An authenticated selected machine and the verified virtual group's conversation bind every recovery. `begin`, monotonically ordered pages, `baseline_end`, and `covered(K)` are validated against the same source generation, recovery ID/sequence and H. Older rounds from the same generation cannot replace a newer one. Chunk fragments are stored durably and the final page is applied only after digest and identity validation.

Business recovery metadata and staged Store facts use the existing replica rows transaction owner. They do not alter the AG message client's received/applied sequence. A durable handler succeeds after the appropriate business transaction, so a failed page remains unapplied and replayable. Restarts restore the recovery readiness fence from persisted metadata. A begin frame does not make a conversation ready.

Pages and concurrent v1 Store deltas are staged without exposing a partial baseline. Only complete source coverage commits the target root's Store replacement and source watermark in one IndexedDB transaction. True source fact versions are retained; no synthetic business versions or transport acknowledgements are created. Other roots and Hub records are preserved. Materialized tables and cached projections are refreshed by their existing owners. A new begin discards only the superseded staging in the same transaction, without listing every discarded row in the bounded commit batch. Repeated covered frames must retain the original K. The completed recovery metadata and original AG inbox remain available for retry/audit.

The source publishes pages of at most 50 facts. Existing Store batch and per-row budgets remain in force. Chunk assembly is capped at 1 MiB / 128 fragments. Atomic baseline installation is bounded to 100,000 candidate entities and 64 MiB of staged fact data; exceeding these budgets fails without committing the replacement. This is not a promise of unbounded snapshot size.

A CLI returning `SYNC_NOT_READY` does not prove the destination application is offline. A bounded `mindcenter.ag_message` diagnostic with `stage=apply_durable`, `causeCode=PROTOCOL_ERROR`, `causeReason=unknown_envelope` can instead indicate a receiver protocol mismatch. Inspect frame type/phase and cursor metadata without dumping bodies or clearing the profile database.

Validation covers mixed v1/v2 delivery, duplicate frames, restart fencing, target-root isolation, source deltas, missing/conflicting pages, forged sender/root, empty Go `omitempty` baselines, checksum failures and a baseline larger than one Store commit batch. Live deployment and business-message execution require separate validation.
