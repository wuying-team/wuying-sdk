# AgentShell SDK contract compatibility

This demo-only SDK extension is derived from the fixed SDK export. The base
`.cache/sdk/` and production SDK repository are never modified. Run
`node scripts/prepare-sdk-compat.mjs`; build resolution must use
`.cache/sdk-compat/wuying-sdk-nodejs/src/index.ts`. Exact source hashes and
replacement anchors fail closed when the pinned upstream changes.

Preparation verifies every base and derived file before reusing the cache;
unchanged content is not rewritten. A task-local lock serializes concurrent
preparation. Rebuilds first verify a complete staged tree and then replace the
disposable cache. `node scripts/prepare-sdk-compat.mjs --verify` checks without
rewriting. A process crash can leave the task-local lock; inspect the recorded
PID before removing that stale build lock. It is not a business-state lock.

The additive public fields are:

- `CreateBase.conversationId?: string`: preserve the caller's product ID.
- `SendRequest.turnId?: string`: preserve the caller's accepted Turn ID.
- `SendRequest.clientMessageId?: string`: preserve the caller's user-message
  correlation ID; this is separate from `clientCommandId` / mutation identity.
- `Conversation.createdAt?: Int64`, `updatedAt?: Int64`, and
  `runtimeAgentId?: string`: read-only owner facts from the existing native
  outbox or Gateway summary fields. Timestamps use SDK decimal-integer
  validation. Missing metadata stays absent; no timestamps are fabricated from
  the browser clock/revision and no carrier is inferred from `agentId`.
- `Conversation.conversationRole?` and `parentConversationId?`: retain actual
  owner topology for primary/group/child/child_delegated records. Child records
  use single mode and remain invisible to ordinary sidebar selectors; they do
  not gain execution capabilities from this read projection. Unknown/missing
  roles are not guessed. `getConversationHistorySnapshot` also exposes these
  exact fields under optional `data.conversationMetadata`, without discovering
  children or constructing parent edges from message text or the queried root.
  That metadata also preserves the fresh SessionResult's typed
  `groupActiveChildren` and `coordinatorConversationId`. Active children must
  retain their exact parent, child/member/Turn identities and owner start time;
  the SDK neither selects targets nor constructs edges. Missing/null child
  arrays stay absent (unknown), while an owner `[]` is an explicit empty set.
  Optional plans retain absent versus null versus `todos: []`, copying only the
  existing standard text fields and preserving `planUnavailable: 'size_limit'`.
  Plans keep the existing 128 KiB each/512 KiB total budgets; violations fail
  instead of truncating or reporting a false empty control snapshot.
- `Conversation.agentName?` and `data.conversationMetadata.agentName?`: retain
  the owner summary's actual nonblank display name. Missing names remain
  absent, without borrowing names from a catalog, product slug or message.
  Execution Agent IDs and product IDs keep their separate original values;
  this metadata adds neither an alias map nor a routing decision.
- `AgentSummary.catalogId?`, `slug?`, `routing?`: copy the canonical Gateway
  catalog's actual identity and known `role/mode/primaryAgentId` fields. The
  management inventory fallback does not fabricate these fields or a primary.
- `AgentSummary.sourceEnvironment?: {type: 'local'|'cloud_desktop'; id: string}`:
  retain the exact nonblank, at-most-256-character `envType/envId` from the
  Gateway product directory for the same Runtime. Unknown/missing scopes and
  management inventory fallback remain absent. No local-hostname derivation or
  current desktop selection supplies this fact. The Host can join this scoped
  identity to an owner Turn for display; SDK storage/execution facts stay intact.
- `AgentManager.getAgentRoutingConfig(ctx, RuntimeRef)`: read the current
  Gateway-owned primary through the existing `gateway.getAgentRoutingConfig`
  method. It returns `Snapshot<{primaryAgent:{instanceId,catalogId,slug}}>`.
  The method must be advertised by `initialize`; absent support is explicitly
  `UNSUPPORTED`. The response is a closed three-string identity. Every call
  reads the owner and keeps the SDK's authorization fences; no primary route
  cache, setter, fallback selection or new routing owner is introduced.
- `SidebarFilter.appConversationOnlyAgentIds?: string[]`: pass the original
  caller-owned concrete Agent ID set to the existing Gateway sidebar methods.
  For those Agents only, the cache path applies the same canonical UUID-shape
  filter before group counts and pagination. Omitted/empty sets keep the prior
  visibility. Inputs are bounded to 64 entries, 256 UTF-8 bytes each, with no
  blank/control-character entries; matching trims and simple-lowercases IDs.
  No Provider list is copied into the SDK. Existing opaque cursors include the
  complete filter and authorization scope, so a changed set cannot widen a
  continuation page. Gateway aggregate counts remain exact owner counts.
  The legacy pinned `listSessions` method has no such request field: its
  existing complete, at-most-1000-row working set is filtered before paging.
  A larger pinned set still fails `UNSUPPORTED`, without claiming completeness.
- `ConversationManager.getConversationHistorySnapshot(ctx, query)`: read the
  existing authenticated owner methods `gateway.getSession` (projection only),
  `gateway.getArtifacts` and `gateway.getFileSnapshots`. The typed result keeps
  authoritative Turn identities, times, statuses and optional results, artifact
  data/owners, and file snapshot metadata/blobs. These independent owner reads
  do not promise a transaction spanning the three methods. All requested exact
  methods must be advertised by `initialize`; unsupported or malformed replies
  fail explicitly. No Provider request, native execution or new persistence is
  introduced. Existing SDK context and authorization-generation fences apply.
  `includeTurnResults`, `includeArtifacts` and `includeFileSnapshots` default to
  true. Explicit false is recorded in `data.requested`; excluded artifact or
  file-snapshot fields are absent, rather than empty claims. Requested arrays
  must actually be returned by the owner, including authoritative `[]`.
  Times are nonnegative safe integer owner values; missing/unsafe values are
  errors. Turns accept the existing Go/camel wire field aliases and are sorted
  by `startedAt,id` without inferring status from messages or a clock. Artifact
  child-owner `conversationId` is retained, legacy `runId` supplies `turnId` only
  when the canonical field is absent, and JSON string data follows the original
  Runtime decoding (including raw legacy strings). Unknown row fields are not
  exposed. `data.workspace` whitelists the owner's actual directory and legacy
  persisted path fields, unmodified workspace mode, and the existing remote
  selection's `workspaceRef/displayPath`. Missing stays absent; an opaque
  workspace reference is never used as a path. No caller workspace cache is
  read. Fresh owner snapshots use the existing summaries readiness semantics,
  independently of IM transcript synchronization; no transcript is downloaded
  for metadata-only reads. A stale owner projection fails `SYNC_NOT_READY`.
  Complete snapshots
  are bounded to 16 MiB, 10000 rows per section, and 100000 JSON nodes/64 levels
  per artifact; exceeding a budget is `UNSUPPORTED`, never a partial/empty page.
- `ConversationManager.getPendingInteractionSnapshot(ctx, ConversationRef)`:
  perform the existing advertised `gateway.listPendingInteractions` read for
  exactly one owner Conversation, with no transcript download or persistence.
  Its result explicitly declares `scope: 'conversation'` and
  `ownerConversationId`; it is not a whole-group approval inventory. Every
  returned item retains a verified matching owner and an explicit owner Turn
  binding. Missing Turn binding is `UNSUPPORTED`; no latest-Turn guess, Provider
  session alias or approval action is added. Display payloads use the original
  recovery fields, with unknown top-level fields discarded. Actual owner `[]`
  is preserved; missing/malformed/failed replies never become empty success.
  The summaries projection is independent of transcript synchronization and
  keeps context/authorization fences. Limits are 512 items, 32 KiB per item,
  1 MiB total and 8192 JSON nodes/32 levels per item; oversized snapshots fail
  `UNSUPPORTED` without truncation. Native zero-item task reads query only this
  root scope, as the fixed Runtime does. Child reads require their own exact
  authorized ConversationRef; this API neither discovers nor guesses children.

Provided IDs must be 1–256 ASCII token characters (`A-Z a-z 0-9 . _ : -`),
starting with a letter or digit. New conversation IDs cannot use the reserved
`acp:` namespace. The extension does not allow caller authority, scope, native
principal, timestamps, server presentation metadata or private Host grants.
The timestamps mentioned above are output metadata only, never create/send
inputs. The overlay's manifest version is `agentshell-frontend-contract-v14`.

Omitting these fields keeps the pinned SDK's allocation and idempotency
behavior. Supplied identities participate in the existing mutation fingerprint;
reusing one mutation key with changed input conflicts. The SDK's existing
operation receipts remain the only client-side durable operation owner. No ID
alias map, second conversation database or retry writer is added. A mismatched
accepted/recovered Turn or message identity remains an unknown protocol outcome.

The wire methods already exist: SDK creation uses `gateway.newSession` with a
caller-generated `conversationId`; sending uses `gateway.sendMessage`, whose
Gateway DTO already accepts `turnId` and `clientUserMessageId`. The extension
only exposes and preserves those IDs. It does not use the distinct private
`gateway.createClientConversationTrusted` grant path, nor alter that contract.

Gateway remains the authorization and durable business owner. Its ordinary
creation contract reuses an ID only for the same Agent/workspace binding;
title/model changes are not a new creation. The SDK's stricter same-mutation
input fingerprint is retained. This extension does not promise that a new
mutation key makes an existing conversation ID a new resource.

The extension requires normal independent review and real environment
verification. Offline fixtures prove ID and receipt behavior, not successful
authentication or Agent execution.

## v10 functional contracts

Cold pinned and archived standard-root listings use the existing authorized
`gateway.listSessions` metadata index, retaining exact archive/pin predicates,
scope-bound SDK cursors, app visibility and the per-source 1000-row limit.
They never activate transcripts. The Native adapter merges all authorized
sources under one remaining-time budget and preserves its activity/ID keyset.
Legacy nonstandard categories and Agent membership filters keep the original
account-query semantics; no standard-only query can claim those domains empty.

The generator composes `caller-identities.mjs`, `workspace-contract.mjs`,
`attachment-contract.mjs`, `interaction-contract.mjs` and
`cloud-pages-contract.mjs`, followed by `create-readiness-contract.mjs` and `message-summary-contract.mjs`, followed by `agent-control-features-contract.mjs`, in a fixed order. The manifest binds every source
file hash and every derived SDK file. No source edits are made in the base SDK.

After Operations has confirmed a successful conversation creation, Service may
pass that actual receipt to an internal, optional group-sync read barrier. It
uses only the original create deadline's remaining time, capped at five seconds,
to wait for the asynchronous IM group to become visible and genuinely ready.
It permits at most eight rounds and twenty directory pages in total. Only the
actual `preparing` state, a complete empty directory result, or an incomplete
sync can wait again; closing, closed, ownership conflicts and malformed cursors
never become readiness. Same-CID waiters share the existing SDK sync permit;
one cancellation cannot cancel another waiter. A new caller arriving after the
last waiter cancelled waits for the old I/O to settle, then verifies afresh
within its own remaining budget.
This local proof does not become a Host mapping or another receipt store. A
readiness failure preserves the confirmed creation result; account retirement
continues to fence the old result. The barrier never retries creation or message
submission, and ordinary synchronization gains no create proof. A successful
create still does not guarantee readiness under an arbitrary server delay.

- `AgentSummary.adapterType?` retains the existing owner-advertised adapter
  fact. It does not infer approval authority from a product name.
- Staged attachments retain actual draft/kind/source/status/preview/time
  metadata. Public attachment preview, committed delete, byte upload and
  cloud staging use existing advertised Gateway operations. Signed cloud
  URLs are forwarded only to the owner, never fetched by the renderer.
  Missing metadata, invalid identities or incomplete commit records fail.
- Interaction resolution metadata remains optional; missing choice/time/auto
  fields are never invented. Public decision-event list/observe APIs retain
  actual public Hub auto decisions with exact root/owner/Turn identity.
  Budgets are 32 KiB per event, 512 events and 4 MiB per snapshot.
  If an older source omits terminal selectedOptionId/resolvedAt/isAuto,
  an already displayed pending card can remain until reload; the SDK still
  rejects responses to the expired interaction. This limitation has no live
  terminal-event verification.
- `ResourceManager.requestWorkspaceFiles` accepts only authorized Runtime /
  Conversation references, closed operations and bounded parameters. The SDK
  gets `GenerateSceneKey` using the fixed ECD 2020-10-02 protocol and actual
  desktop metadata, then accesses only the files/preview resource paths. The
  key and remote URL remain within SDK authentication. Requests have a 45 s
  deadline, eight concurrent reads, 10 MiB JSON and 64 MiB download limits;
  redirects, arbitrary URLs, traversal and session overrides are rejected.
- `requestRemotePreview` supports create/read/touch/release over the actual
  owner preview session, retaining policy, sourceVersion, expiry and Office
  entryPath. Range reads are at most 1 MiB. The browser's opaque handle is a
  temporary transport reference; it is never a new business identity.
  `RemotePreviewResource.sourceVersion` and `sourceVersionEvidence` declare
  `response-header` or `owner-manifest` proof. Only when CORS hides the version
  header does the SDK read the formal manifest after the range, for the exact
  same opaque session. Session ID, kind, expiry, size and actual Content-Range
  are checked; the Native consumer additionally checks its initial version
  and MIME. Existing conflicting headers fail, and no missing HTTP header is
  fabricated. A complete browser representation shares one at-most-45-second
  auth-linked deadline across all chunks, rather than restarting per chunk.
- `ConversationManager.saveConversationArtifact` uses the existing advertised
  artifact-save operation and durable SDK mutation owner, with actual child
  ownership and idempotency. It creates no artifact database.
- `AgentManager.callCloudAction` admits 54 fixed original Shell actions and
  endpoint/version mappings. It injects actual SDK LoginToken/SessionId and
  does not fabricate SessionToken. Raw HTTP status and business envelopes are
  retained. Caller credentials/endpoints, sensitive grant actions, more than
  128 KiB input or 2 MiB output are rejected. No automatic write retry occurs.
  Enterprise usage reads preserve the original two appstream-center
  `2021-09-03` credit queries and the central ECD `2020-10-02`
  `AnonymousDescribeRunIdDeductions` route. The personal-edition
  `DescribeDeductionSummary` and `DescribePackageBills` routes require a real
  SessionToken-only credential, which the pinned SDK owner does not expose;
  they fail before network with `UNSUPPORTED: SESSION_TOKEN_REQUIRED`.
  LoginToken and login SessionId are never substituted, and the `Deduction`
  write action is not admitted.
- `AgentManager.listCloudAgentInstances` is a separate managed directory API
  over the same authenticated SDK container. The pinned Shell's
  `pop/agent_instances.rs` owns the filter and page contract: 50 filter values,
  128 bytes per value and pages of at most 500. The API preserves actual Count,
  cursor, provider, resource and status facts; it does not create IM Runtime
  authorization or substitute normalized SDK Agent states. Connection material
  and arbitrary Properties never reach the renderer. Missing owner directory
  fields are errors. In-flight results fail after the SDK's scope is retired.
- `Message.inputBlocks` is an optional read-only canonical user-input view.
  Only non-redacted Store `__user__` bubbles with an exact source/Turn/item span
  can expose ordered text and attachment references. Summary blocks and message
  revisions are unchanged. Late Item delivery updates public observer snapshots;
  no resolved execution paths or provider-private content are used as fallback.

The browser adapter follows pinned `commands.rs` desktop detection semantics:
the explicit Gateway fallback has `source=gateway` and `is_cloud_desktop=false`;
the exact-local-instance detector returns none. The CDS physical-host query
describes the browser Host only. It does not reclassify the remote Runtime.
Personal drive discovery follows pinned `wydrive/api.rs` edition, first-drive,
capacity and readiness rules using actual SDK HTTP responses and the verified
account projection. The Host's process-local installation UUID is shared by
drive discovery and the original renderer's ledger queries. No drive cache,
transfer database, auth copy or implicit remote desktop identity is created.

New cloud-envelope and SceneKey credential requests explicitly reject HTTP
redirects. The Scene path opts into a new `denyRedirects` option; existing SDK
callers keep their previous default. The resource endpoint may use a genuine
owner-advertised nondefault HTTPS port, as the fixed native protocol does.

Renderer adapters use public SDK snapshots and subscriptions. Resumed and
reopened active/interrupted Turns are observed without another send; terminal
message coverage is checked through public cursors and actual Turn.messageIds.
Tools/reasoning come from public live process records. The Host's HTTP preview
bridge owns only expiring transport queues; Node never owns SDK tickets.

Tests executing the original frontend consumers and real SDK implementations
against fixtures prove contracts. Actual-account UI results, including any
remaining owner/protocol failures, are recorded separately in VALIDATION.md.

## v12 committed message file summaries

`Message.committedSummary?` retains only the existing Store message summary's
file entries and actual source conversation bindings. It is read-only presentation
metadata, separate from `getArtifacts` and never an artifact persistence owner.
Entries whitelist path, sourceConversationId, previewPath, summary and artifactId;
unknown fields are discarded. An entry conflicting with an explicit message
source is rejected; when that source is absent, only an explicit entry source
can bind it. No root/selected-desktop fallback is used. Missing, malformed, oversized or unbound summaries
remain unavailable. The committed summary contract allows at most 20 files.
The decoder additionally bounds paths to 8192 characters, descriptions to 4096,
identities to 256 and normalized UTF-8 metadata to 256 KiB. No reply-text parsing, workspace-root guessing or
file-existence/authorization claim is introduced. The original Shell reader
builds its own display-only file cards; previews still require an authorized
source-conversation read through the existing resource APIs.

Historical and live projections retain the summary. Expanded details retain
these file cards alongside the exact public answer/process; they do not
promote partial process coverage to complete. Actual summary/Item redaction
clears both text and file metadata and exposes only an empty redaction marker.
A same-revision late redaction triggers the existing bounded exact readback,
without fabricated revisions, execution failure or message replay. The pinned SDK source
snapshot and production SDK remain unchanged.

An explicit committed redaction marker also overrides older full-detail Items
during refresh. The Host clears the existing exact CID/MID detail query cache
on redaction, cancels old in-flight reads and refetches active observers. Empty
safe detail records do not trigger a reset loop; no separate message cache or
Turn-wide redaction scope is introduced.

## v13 original session-control features

`AgentSummary.features?` retains the existing canonical product directory's
boolean `approval`, `thinking` and `steer` fields, and nothing else. Explicit
false stays false; absent/malformed fields stay unknown. The wider management
inventory cannot supply these facts. No name, product role or selected desktop
creates a capability. The Host forwards approval/thinking into the original Runtime
descriptor, letting the unchanged Shell discovery/session-control logic expose
its existing menu. The menu retains its existing Full access confirmation.

This is a read projection, not a permission decision. Existing authenticated
configuration writes, CAS/outcome handling and owner readback remain unchanged;
a capability flag does not write a preset or prove Runtime application.
When an explicit current value is absent, the original Shell role fallback
remains intact; that display label is not proof of a persisted selection.
Unknown/missing features retain the previous conservative behavior. The original
Gateway-authoritative ACP type rule is still owned by the original Shell.

The SDK retains owner steer metadata for fidelity, but the Host still advertises
steer as false: v14 wires its invoke, but the pinned renderer automatically restores
unknown steer results into the ordinary sending queue. That queue requires a
frontend contract correction before safe admission. The user has chosen to keep
the frontend unchanged, so this action remains disabled. Owner support alone cannot
enable an unimplemented browser operation.

## v14 conversation lifecycle and steer correlation

The public `ConversationManager` adds `deleteConversation`, `forkConversation`,
`promoteConversationToGroup`, and `buildConversationContext`. These use the
existing Gateway methods and method advertisement, with the existing SDK
Operations owner, stable mutation fingerprints and query-only receipt recovery.
Delete requires the exact source CID and `deleted:true`. Fork accepts an exact
closed Turn and distinct caller target UUID; promote uses only the actual
Gateway target. The SDK receipt remains source-scoped and exposes the derived
`targetConversationId` separately. The Host returns that target in the original
Runtime DTO. Confirmed fork/promote receipts use the existing bounded create
readiness hook for the target, never a copied mapping or another business write.
A readiness gap preserves the committed receipt; authorization retirement wins.

Context building writes the owner's handoff state, so it is a command rather
than a retryable read. Only text/voice modes and optional session_switch trigger
are accepted. Its schema, source CID and modes must match the request. Only the
existing ContextBundle top-level fields survive, with a 1 MiB encoded budget.
The Host does not persist another bundle or promote arbitrary user input into
trusted agentContext. Voice functionality is not implied by this API.

`steerTurn` adds optional `clientMessageId`, included in the original mutation
fingerprint; omitted input preserves legacy allocation. The exact Turn and
message ID must match the actual receipt. `Message.controlInputMessageId?`
comes only from the exact completed single-Item Store user span at the same
root/source/Turn. It is not inferred from a Hub event, pending row, body text,
summary, redaction or source-key prefix. Host consumption events require that
fact, never acceptance alone; late same-revision identity can be forwarded once
without restoring a redacted body. The renderer's unknown-result queue issue
keeps browser steer capability disabled; the user has explicitly retained the
zero-frontend-change boundary.

This version also retains canonical boolean `features.fork`; fallback inventory
cannot fabricate it. It does not enable the remote MCP selector, fabricate a
local catalog authority, or claim complete skill/context-injection support.
Those remote contracts remain outside this safe lifecycle increment. The user has excluded these restricted frontend actions under the unchanged-UI
constraint; architecture document 41 §§10–11 records that decision.

Real fork validation found an owner `message_sequence` negative intermediate
snapshot, rejected by the existing unsigned decoder before appliedSeq advances.
The original fork command returned a target and closed Turn, but that does not
prove usable history. Host `sessionFork` therefore remains false; no browser
feature is claimed from the SDK mutation receipt alone. The original proposal and scoped metadata evidence are recorded in TASK.md.
The user has since approved and the local Gateway owner fix is implemented;
the remote has not been updated, so browser fork remains disabled. The SDK does not
skip the row, take an absolute value or report a false ready state.

## Question deadline parity (2026-11-09, user-authorized)

Pending question admission follows the pinned desktop Runtime: the original question card has no local deadline, and Gateway decides acceptance. The Node command adapter and native Go/Java exports retain deadline metadata but no longer reject questions solely for an elapsed valid deadline. Permission deadlines, authorization, scope, identity, lifecycle, write-version/CAS, malformed metadata, uncertain receipts and no-replay fences remain. This is a question-only policy change explicitly requested by the user, not a relabeling of an owner-expired or unknown interaction. No source patch is applied to the pinned Shell/SDK originals; the compatibility transform manifest covers the derived implementation.

## Approval display metadata (2026-11-09)

Pending snapshots add bounded, read-only message/command and approval*/risk/detail display fields. The approvalRequest view carries only the exact permission subrequest's command, toolCallId, cacheability, proposedRule, intent tool name/arguments/accesses/session-scope description, and evaluation risk/reasons. Lookup/metadata review and escalation map to their original approval display fields; the surrounding lookup, grants, receipts and unrelated request fields are not added. Go and Java public projections and Node validation share this additive boundary. Existing budgets, owner/Turn checks and submission authority stay unchanged. The Host uses the same presentation for live and restored cards, retaining offered opaque IDs and enriching only labels/kinds/context; no option or grant is invented.

## Inline approval display and recovery (2026-11-09)

Interaction.displayDetails is an optional, read-only 32 KiB view from the same authorized public asked frame, bound to its exact owner, Turn, request and permission kind. The shared pending decoder lives in the lower SDK business layer; Managers consume it without reverse dependencies. Node, Go and Java preserve normalized approvalRequest and encoded metadata/context using the existing display whitelist; private lookup/grants/receipts and unknown fields are not exposed. Display metadata does not enter response versions or supply lifecycle/options authority.

The Host resets a recovery episode only after complete usable SDK pending detail returns. A later preview loss permits another read, with at most 32 attempts per watch and no repeated attempts for an unchanged failed episode. No timers or business writes are introduced. Hydration can fall back from UNSUPPORTED/TIMEOUT/SYNC_NOT_READY only to a nonempty ready/complete/controlReady SDK interaction view with exact scope, write fences, usable detail and a fresh active/interrupted owner history Turn; empty, partial, foreign, auth failures or completed owner Turns cannot revive a pending card. The original frontend remains unchanged. Live pending UI and approval execution were not exercised in this turn; see VALIDATION.md and evidence/approval-detail-recovery.
