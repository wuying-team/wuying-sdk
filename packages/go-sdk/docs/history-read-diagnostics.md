# History read diagnostics

`ListConversationHistory` can emit the debug event `wuying.history.read.meta.v1` through the existing configured Service logger. The default discarded logger and ordinary info-level handlers emit no event. This event is supporting diagnostic metadata, not a new source of readiness or execution facts.

An unsuccessful original call emits at most one event. Each Service admits at most 64 events over its lifetime and suppresses the same phase, closed transport code and hashed original query scope for 30 seconds. The emitted fields are bounded to 1 KiB before the handler envelope. A custom logger controls its own delivery; logger panics are isolated from the original result. No log destination, collector or retention policy is installed by the SDK.

The phase is the last instrumented original read boundary: `resolve`, `verify`, `history_get`, or `chunk_completion`. The latter includes local assembly and its completeness checks. `transportCode` comes only from a typed AGMessage error at that boundary and a fixed code set; `NONE` means no typed transport cause was captured, and `OTHER` means an unrecognized typed code. Neither value identifies a root cause. `businessCode` is the unchanged public error classification. Hashes identify the original query references without logging their raw values; `hasBinding` and a group hash indicate whether this call resolved a read binding. They do not confer ownership, readiness, or permission. The ordinal counts admitted diagnostics, not transport attempts or successful operations.

No error text, request or response body, prompt, credentials, or raw runtime/conversation/group identifiers are logged. These events do not change publication, synchronization, outcome, retryability, page limits, transport retries, timeouts or persistence. In particular, a diagnostic must never authorize mutation replay. The controlled WebSocket test proves that a real `PERSISTENCE_UNKNOWN` response reaches the `history_get` diagnostic while the original four read attempts and `SYNC_NOT_READY/not_started` result remain unchanged. This is local evidence; deployment collection and SLS queryability have not been verified.

## CID-first resolution and closed resolve substages

Conversation read resolution uses the existing OWNER-authorized IM operation
`resolve_virtual_group_v1`, with the original Conversation ID and an optional
controller hint obtained from the authorized Runtime directory. This matches the
Node and Java read locator path; it does not scan the member-visible directory.
An explicitly requested Runtime must still match the returned controller through
the existing authorized directory mapping. The response must bind the exact
Conversation ID, a ready virtual group, and a positive membership generation;
the existing cache owner enforces stale/revoked membership. A resolver result is
metadata, not execution authority, and does not activate a Runtime, download
history, or advance received/applied cursors. Each original resolve invokes this
locator once. Typed `UNSUPPORTED_VERSION` is exposed as `UNSUPPORTED`; no error
text, generic internal error, or unavailable locator triggers a member-directory
fallback. Existing verification, history loading budgets, cursor completeness,
and publication behavior are unchanged.

For failed history calls, `resolveStep` records the last closed sub-boundary:
`resource_list` (authorized resource directory), `client` (client preparation),
`directory_auth` (authenticated directory readiness), `lookup` (CID locator
invocation), or `binding` (returned locator validation). It is `none` once the
call moves to verification, history reading or chunk completion. `lookupCalls`
is 0 or 1, counting the original resolver method invocation, **not proof of a
wire dispatch**, and `lookupOperation` is respectively `none` or
`resolve_virtual_group_v1`. No additional POP/IM query is made for diagnostics.
The existing 64-event/30-second/1-KiB budgets remain in force. A `resolve` event
with `NONE` from an older SDK cannot distinguish these substeps or establish a
remote directory page count.

A local controlled reproduction shows the old filtered-list implementation can
repeatedly stop after 20 legitimate empty pages with opaque continuation cursors
and restart from the first page on the next call. This proves a failure mode;
it does not establish that a particular cloud failure traversed those pages.
Local Service and actual WebSocket tests cover the new owner locator, strict
binding checks, no fallback and cancellation. Cloud validation of this change,
deployed collection and SLS queryability remain unverified.


## Scoped cold conversation activation

`SyncConversation` and the existing cold `ConversationView`/public default-cache
read path now consume the **same** owner CID resolver and read-binding validator
as independent history reads. Explicit Runtime/controller, exact CID, ready
group, membership generation and join floor remain bound. The original Runtime/control preparation remains in the existing group owner;
its exact-group authorization and binding re-read precede history activation.
It still requires `SyncGroup` history receive and apply completion; a locator
response alone never makes the conversation ready. A post-completion authoritative binding check rejects membership or
controller changes. Warm, full-history-preload and authorized offline-cache paths
retain their existing behavior. A member-visible directory is not a fallback.
The actual public directory-list API still returns its real opaque pagination.

Failures inside this scoped sync path can emit the separate debug event
`wuying.conversation.sync.meta.v1`. It uses the same Service diagnostic budget
(64 total across both event types), the same 30-second per-scope cooldown and
1-KiB metadata limit. The closed phases are `resolve`, `runtime_activation`,
`verify`, and `sync_group`; resolve substeps and invocation count retain the
meaning above. Successful calls emit neither event. The event describes only
this original sync path, not a remote page count or proof that a failed public
method entered it. Errors before scoped sync remain outside this event.
No extra diagnostic query, new destination, persistent readiness state or retry
is introduced. The native private sink may allow a fixed read-operation list;
that is observation binding, not SDK operation admission.

The original Go6f full32 result (21 PASS / 6 FAIL / 5 BLOCK) is preserved.
Five failures stopped at cold `getConversation` before any send/history method;
one attachment flow had one original send before a cold `getTurn` failure.
Both reads reach this common activation path. A controlled actual-Service/WS
reproduction proves the old 20-page filtered-directory failure mode, while the
exact cloud page traversal remains unproven. Controlled tests reject wrong
controller, invalid/changed generation, foreign batch binding and incomplete
activation; they also prove warm reuse without re-downloading history. No cloud
Run is retrospectively changed by this local fix or its diagnostic metadata.
