# CLI v0.1 engineering contract

## Alibaba Cloud administrator OAuth

`auth oauth --aliyun-profile <name> [--reuse]` adds administrator OAuth without
changing organization password login. Interactive sign-in is delegated to the installed
official `aliyun configure --mode OAuth --profile <name>` process (no shell); reuse
resolves an existing named OAuth profile. The original Wuying credential file is replaced
only after successful credential resolution. No remote resource action or user LoginToken
exchange is implicit. The CLI does not create RAM applications or change RAM permissions.
OAuth configuration prompts are interactive terminal output; credentials are never JSON output.

The Wuying profile persists only aliyunOAuthProfile and clientId. The explicit reference
is exclusive with other modes and also available from the existing JSON/environment entry.
The pinned @alicloud/credentials 2.4.7 CLIProfileCredentialsProvider alone owns token
exchange/cache/rotation persistence in ~/.aliyun/config.json. The CLI validates OAuth mode,
private-file ownership, STS expiration and persisted signing snapshot; provider failure or
fallback never selects static keys or user credentials. Errors expose fixed metadata only.
The CLI excludes the credential transport's httpx:* debug namespaces even under inherited
DEBUG=*; interactive child CLI also receives no inherited debug or Alibaba credential/log
overrides. Regression checks cover dummy authorization headers, refresh bodies and token
responses in fresh processes without external network access.
`scripts/patch-credentials.mjs` applies a version/layout-guarded compatibility fix to the
pinned provider's runtime response parser: live OAuth exchange returns AccessKeyId,
AccessKeySecret, SecurityToken and Expiration, whereas 2.4.7 expects camelCase fields.
Only field normalization is patched; conflicting duplicate casing fails closed before
cache/persistence. Acquisition, refresh, expiration and persistence remain provider-owned.
Both casings, rotation and conflict rejection are regression-tested. Revalidate the patch
before upgrading the dependency; unexpected layout/version stops installation.
Any NODE_DEBUG/NODE_DEBUG_NATIVE enabled at module import or later rejects OAuth before
credential access/transport: Node core diagnostics are initialized at process startup and
are not controlled by the debug package. Other credential modes keep their existing behavior.
One local Wuying whole-config lock under ~/.config/wuying-cli-oauth serializes all this CLI's
OAuth consumers across profiles/data directories, because the official callback rewrites the
whole official config file. Its existing PID lock recovery applies. In-process
single-flight prevents duplicate rotation. Other Alibaba Cloud tools do not share the lock;
concurrent modification/refresh of the official config is unsupported and can require re-login.
The dependency does not accept AbortSignal: after request cancellation no delayed mutation
is dispatched, and cleanup drains any refresh before releasing ownership. A process crash
can still interrupt upstream rotation/persistence; fresh browser authorization may be needed.

The CLI supplies the public Node root Client credentialProvider; each RPC obtains one
atomic AK/SK/SecurityToken snapshot, including create wait and Runtime result queries.
The SDK signs SecurityToken and retains the existing no-retry/error/endpoint boundaries.
Static AK/SK and user flows remain compatible; no browser administrator Client, IM/user
storage, second resource event owner, or Go/Java OAuth entry is added. ASP explicitly rejects
OAuth administration. auth status is configuration-only; OAuth credential resolution does
not certify ECD permissions. Logout clears the Wuying reference only, preserving official
tokens and RAM consent. See README for official-token removal and first-use RAM prerequisites.
Existing command receipts/errors cover the diagnostic boundary; no new auth-body, per-query
or SLS log is added. Browser authorization, real RAM/ECD and production collection require
separate real-environment acceptance; local contract tests are not that acceptance.

## ASP browser host

asp open uses the public browser Client.buildAspManager and the three existing ASP
methods; no WebRTC protocol, remote desktop authorization, or Agent mapping is copied
into CLI. Browser assets are shipped with the CLI and the SDK dist-browser artifact.
The CLI retains profile ownership and its existing file lock for the foreground lifetime.
Default ASP deadline is one hour; an explicitly supplied --timeout remains authoritative.

Embedding adapters may explicitly pass `--viewer-fd 3`. The one-use URL is written
only to inherited pipe 3, never ordinary output; the non-secret local session ID
remains in existing bounded lifecycle metadata and is also included in this handoff.
The adapter must keep this pipe and launch address private to its authenticated GUI.
The default system-browser behavior is unchanged. `--embed-origin` additionally
opts into one exact `dsh-app://app` or HTTP(S) loopback application origin and
requires this private pipe. Default framing remains denied. The explicit mode
sets CSP frame-ancestors to that origin and admits cross-site iframe navigation
only for the static root document. API Origin/Bearer checks and no-CORS remain
unchanged. Embedding does not add guest media, clipboard, or file permissions.
Adapters retain launch URLs only in UI memory, never chat, logs or layout storage.

Credential ownership is sequential: withSession completes user login, persists the
initial tuple when applicable, and closes the Node Client before opening the browser.
The browser Client alone refreshes the login and owns ASP. It sends bounded tuple
snapshots to the CLI for existing-file persistence, never password/AKSK; exact original
session/end-user identity is enforced. A monotonic local report revision prevents
out-of-order requests from rolling the saved tuple or displayed status backward.
This is a snapshot consumer, not a second credential refresher or task-state database.

The host listens on 127.0.0.1 with an ephemeral port, exact Host/Origin, random Bearer
capability, no CORS, no-store responses and a single-use 60-second bootstrap. The URL
fragment is removed by the page and is not CLI output; no login credential is put in
the localhost entry URL/static assets. Request bodies are capped at 64 KiB, connections at 8, request/header
timeouts at 10/5 seconds. State/credential reports run at most once per five seconds
plus terminal reports; credentials are saved only when changed. Only changed status
metadata is emitted in JSONL; there are no CLI diagnostic body/credential/SLS logs.
The authenticated lifetime socket closes with the host so browser cleanup does not
depend on background-tab timer cadence. All termination paths stop hosting; browser
cleanup calls ASP stop and Client close. A cancelled pending SDK ASP creation is
stopped before start. No remote desktop stop/delete/cancel is implied.
Normal terminal reports follow browser owner cleanup before the host releases its
profile lock. Renderer/lifetime socket loss ends hosting as unknown; it is not proof
that cleanup or an in-flight credential rotation completed.
Native WebSDK connection/transport behavior remains SDK-owned, including its temporary
origin-local applicationItem/connectType/regionId compatibility caches. The viewer
clears those known keys at startup and after cleanup; a crashed renderer can leave
browser site data. It does not clear unrelated browser settings or create a new login store.

## Organization password login

`auth login --stdin` accepts organizationId, username, password and optional clientId/loginRegionId.
It initializes the SDK's unified user Client and waits on its existing credential owner. Only a
successful final LoginToken/SessionId/EndUserId tuple is saved in the existing private credential
file; passwords are never saved. Failure leaves prior credentials unchanged. `auth import` rejects
password persistence. The same inputs in WUYING_CREDENTIALS or organization/username/password
environment variables are ephemeral. Secret command-line arguments are not provided.
The SDK owns HTTPS, initial GetLoginToken, verification-stage rejection and subsequent token
rotation. No separate CLI login or refresh state is introduced. LOGIN_CHALLENGE_REQUIRED exits 4;
the CLI cannot continue MFA/SSO/change-password stages. See the SDK's unified Client contract.

## Runtime command extension

Runtime command execution and observation use the public root buildRuntimeManager
and its runCommand/subscribeCommand; no CLI signing, polling or status owner is added.
Only administrator 0930 is enabled in this release; the user/1002 surface is reserved.
JSONL forwards the SDK's bounded events. The final success requires all explicit
targets to finish successfully. Remote failures preserve structured results;
observation failures preserve recovery coordinates without authorizing another write.
The existing resource-session path owns initialization and closure. No script/output
database, idempotency journal, remote StopInvocation, or diagnostic body logging is added.

## Scope and ownership

The initial CLI delivery added only the `wuying-sdk-cli/` package. The later AK/SK
and Runtime command extensions also add public root-Client/Runtime APIs to the
Node.js, Go and Java SDKs, as described above and in the unified Client contract.
Gateway, Shell, database schema names, remote authority and authorization remain
unchanged. Pre-existing uncommitted changes outside this task are not absorbed.
The SDK build is an isolated snapshot of current
source, explicitly identified by `src/sdk-build.json` (including a dirty-source
flag); this is not an assertion that the upstream branch's commit alone contains
that source. The SDK's recorded version 1.0.0 does not imply registry publication.

The AK/SK extension adds a credential mode and thin root-Client command adapters
inside this CLI package. `desktops` exposes create/wait/start/stop/reboot/reset/delete;
`auth code` uses the root getAuthCode. No signature, credential exchange, permission
policy, resource lifecycle or event center is reimplemented. AK/SK sessions bypass
the user-storage/IM/rotation path; user desktop commands bypass only IM preflight
and retain the existing user credential/storage owner. Existing Agent commands and
their request journals retain their original user-mode semantics.

| Fact | Owner | CLI use |
|---|---|---|
| Remote routing, conversation and Turn facts, permission decisions | Gateway / remote execution authority | Public Manager requests and projections |
| Login/IM token exchange and refresh | Existing SDK credential owner | Inputs and persistence of its snapshots; no second refresher |
| Business replica, idempotency operations and recovery checkpoints | Existing SDK storage implementations | Persistent IndexedDB runtime capability |
| IM inbox/outbound/deduplication and client installation identity | Existing SDK message store | Same runtime capability; no duplicate transport implementation |
| CLI profile, process lock, request input hash and accepted IDs | CLI | Private local operational metadata; never a remote task-state database |
| Skill discovery and command invocation | Codex and installed Skill | Existing local Skill mechanism; no permission override |

The CLI-managed Skill installs its command-mode guidance and cloud-operations
reference together, including on a repeat install. Agent task selection/recovery
remains separate from resource and administrator-script execution. Login challenges
are not Agent interactions; administrator capabilities are never selected as a
fallback for user-mode failures. Skill instructions do not authorize resource writes
or privilege escalation beyond the user's task. The installer keeps its managed
directory marker and refusal to replace unrelated Skills.

User-facing remote identities are explicit runtimeId/conversationId/turnId.
No Agent name is hard-coded in routing. No command bypasses SDK authorization or
directly connects to a private Agent management port.

## Runtime persistence

The CLI supplies `globalThis.indexedDB` and related IDB constructors using pinned
IndexedDBShim 19.0.7 backed by SQLite. It does not define `window`, `document`, or
`location`, which would select browser code in the SDK. `checkOrigin:false` is a
local storage-origin setting for a non-browser process, not a network
authentication change; private profile directories and the OS user isolate data.
Business and IM database names, stores, keys, sequences, and atomicity remain SDK
owned. An additional health database only records the storage-probe creation time.

`scripts/patch-idb.mjs` applies two exact, version-guarded Node compatibility fixes
to the installed dependency's ESM transaction scheduler:

1. A nextTick scheduled from a microtask preserves the entire Promise microtask
   checkpoint before the next request can deactivate a transaction. The original
   single-microtask scheduler fails the SDK's nested-await transaction operations.
2. An already-aborted transaction must not subsequently acquire an empty SQL
   writer whose completion callback is never released.

Unexpected version/source layout stops installation. This is not a browser
polyfill patch and does not modify the sibling SDK. Tests exercise real SDK
storage, atomic rows/checkpoints, abort-before-start, rollback-after-write,
operation receipts, message deduplication/cursors, installation identity, account
isolation and process restart. Changing this dependency requires revalidation.

## Credentials and concurrency

Environment credentials are transient. POSIX `auth import` deliberately uses a
private plaintext file, not encryption or a keychain. v0.1 does not implement
Windows secret-file ACLs and rejects persistent import on Windows. Network
requests remain SDK owned; local imports are not considered server validation.
Credential snapshots are saved every second and at shutdown; a crash in that
window can require fresh credentials. A profile lock prevents concurrent refresh
and duplicate ownership of the same local IM installation. Request journals are
isolated by clientId/sessionId/endUserId and never contain the task body or secret.
No databases are cleared as a side effect of auth logout or account change.

AK/SK is accepted from the same JSON import/environment entry and from paired
WUYING_ACCESS_KEY_ID/WUYING_ACCESS_KEY_SECRET variables. It is mutually exclusive
with user credential fields; explicit WUYING_CREDENTIALS remains the first source.
Imported keys use the already documented private plaintext storage. They are not
rotated, bound to user request journals, or echoed in status. The one-use authCode
requested by `auth code` is intentional credential output on stdout, not a log.
Administrator and user provisioning steps use distinct profiles and must respect
environment-source precedence. Endpoint overrides are SDK configuration inputs.

Provided resource request JSON is bounded at 64 KiB, with exactly one file/stdin source.
Only desktops create may omit both sources to use SDK defaults; explicit empty file
paths are invalid and must fail before opening an SDK session.
SDK request validation remains authoritative. Mutations report acceptance, not
terminal resource status; reset rejection items produce nonzero exit with the
full per-desktop receipt. Creation waits use the SDK event center, not CLI polling.
No write retry, implicit selection of existing target desktops, default mirror of resource facts, or
new persistent request journal is added. Resource receipts/requestId are the bounded
diagnostic evidence; raw upstream error bodies, keys and input JSON are not logged.
Real cloud provisioning and production collection/SLS still need separate acceptance.

## Customer Skills

The CLI package owns and ships `wuying-cli`, `wuying-remote-desktop` and
`wuying-cloud-resources`, including the references and metadata each entrypoint uses.
`wuying-cli` covers installation, authorization and conversation workflows; its source
is `packages/cli/skills/wuying-cli/`, released with the CLI rather than maintained in Gateway.
`codex install` installs all three into the chosen
user/project Skill directory, with a machine-local executable fallback. It preflights
all destinations and only replaces files in CLI-managed directories; it refuses
unmanaged destinations and symbolic links in managed paths. Extra customer files are
preserved. The legacy singular `skillPath` result remains the remote-desktop entry;
the additive `skills` array reports all installed entries, preserving the original two
entries and appending `wuying-cli`.

Skills are instructions for the existing public CLI. They do not grant credentials,
change permission policy or resource state ownership, or implement a second transport.
Installation is a local file operation and performs no cloud requests. A host must
support loading Skills and allow invoking the CLI; only the Codex installation path
is automated, other hosts use their own supported mechanism. Template changes and
CLI command changes must be shipped and documented together.

## Execution and failure behavior

For natural-language Agent tasks, only an authoritative completed Turn means task success. Runtime commands instead use the per-desktop completion contract above. Accepted receipts,
stream end, permission receipts, and cancel requests are separate states.
The CLI subscribes before send, drains bounded stream updates, and releases
subscriptions on every outcome. Unattended pending interactions return exit 4.
Timeouts and signals end local waiting, never silently cancel/retry a task.
Unknown attempts retain the stable ID and do not trigger another send.
JSON keeps projection metadata and pagination; incomplete snapshots are not
treated as authoritative absence. Stream message snapshots replace prior versions
in the transient renderer; they are not a second persisted history.
After a completed Turn, public `getMessagePresentation(consistency:refresh)` reads
the final answer independently of a lagging local message projection. Missing or
partial presentation coverage remains explicit in `resultCoverage`; no answer is
invented from a terminal flag alone.

## Explicit archive and independent history

The additive `conversations archive` command invokes public
`ConversationManager.archiveConversation` once. Existing profile/context and SDK
operation owners remain unchanged. No CLI mutation ID is invented for a public
method without MutationOptions; unknown outcomes remain unknown and are not retried.
An acknowledgement does not prove terminal execution or resource cleanup.

`conversations history` resolves public authorization with
`resolveConversationRead`, then reads public `listConversationHistory` with that
group. The Runtime argument is the SDK read hint, not an execution grant. It
preserves the membership-based history projection, binding, opaque cursor and
original SDK errors, without replacing them with local listMessages or execution
readiness. It does not install a second history store. Display cursors belong to
the same SDK Client lifetime; `--all` is an explicit bounded same-Client page loop
(maximum 128 pages, 1024 messages, 4 MiB), not a cross-process cursor cache.
Duplicate messages, changed projection, repeated cursors, budget exhaustion or any
SDK failure prevent partial success. No new credential access, business logs,
provider branches or transport override are added to production CLI code.

## Validation and release limits

Existing SDK history synchronization is also a boundary: a fresh profile may lack
the conversation/message anchor required for an authoritative presentation read.
The CLI preserves `SYNC_NOT_READY` rather than bypassing that ownership check.
Recovery is verified with the original persistent profile; full backfill after
reinstalling/clearing data is not claimed by this release.

See README for the command/output/exit-code contract and installation commands.
Dependency native builds and Linux/Windows behavior require platform validation;
macOS success alone does not certify them. Real environment acceptance must
separately record account, chosen Runtime, created Conversation, accepted Turn,
terminal result, and read-only task evidence without credentials.
The initial delivery did not include npm publication, git commit, or push. The user subsequently authorized committing and pushing this CLI package; npm publication remains outside the requested scope. Independent code review
and a context-free document reader review are required before delivery. Any
remaining limits must be reported as WARN rather than hidden by local test success.

`desktops create` 未给 --request-file/--stdin 时向根 SDK 传空请求，默认项和模板解析由 SDK 拥有；其他桌面命令仍要求明确请求。默认配置见统一 Client 合同，不由 CLI 复制签名、网络解析或模板选择。

CLI 的认证预检是 SDK 自带集成所用的内部 getIMCredentials 调用，不是对客的取 IM Token API。交付 TypeScript 声明不含该方法；续期、失败映射与凭据归属继续由同一 SDK 认证 owner 管理。CLI 没有复制刷新实现或对外增加 refreshLogin 命令。


## Optional Runtime-connect diagnostic sideband

Default logger output remains fixed level metadata. Explicit
WUYING_RUNTIME_CONNECT_DIAGNOSTICS=1, WUYING_RUNTIME_CONNECT_RUNTIME_ID=ecd-... and
WUYING_RUNTIME_CONNECT_REQUEST_ID=<bounded ASCII identity> enable only the existing
SDK warn's canonical mindcenter.runtime_connect JSON with exactly runtimeId/stage/code.
Runtime must match the supplied scope; stage is relay_connect/runtime_open/agent_catalog,
code is1..64 uppercase ASCII letters/digits/underscores. Other messages/args/bodies,
expanded/noncanonical payloads, duplicate keys and known credential substrings are dropped.
The only extra output is canonical newline stderr schema
wuying-cli-runtime-connect-diagnostic/v1 with requestId/runtimeId/process pid/stage/code;
<=512 bytes per record, <=16 records/8KiB per CLI process. Sink/parser failure is isolated.
No logger argument is serialized. No default readiness/timeout, authentication/persistence,
Client count/close, retry or write behavior changes; no warmup or second owner is added.
Collectors must bind the exact original requestId, owned Runtime and actual child PID.
Collection arrival time is not a service event time. This event supplies neither epoch nor
native RPC/server RequestId, and cannot establish exact generation/server correlation,
readiness, operation success, SDK coverage or cleanup authority. Absence of a record does
not mean no connection was attempted. Existing SDK per-key30s dedup/report-map bounds remain;
no body/SLS collection or cloud validation is added by these local logger tests.
