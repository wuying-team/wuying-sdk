# Wuying CLI v0.1

Organization password login uses the same user Client:

```sh
# Supply secret JSON over stdin from a secret manager or protected input source.
secret-provider | wuying auth login --stdin
```

Input is `{ "organizationId": "ORG12345", "username": "user", "password": "..." }`, with optional
`clientId` and `loginRegionId`. The organization ID is a LoginIdentifier, not an office network ID.
The command exchanges credentials online and saves only the resulting LoginToken tuple in the
existing private 0600 profile file. Passwords never enter that file or command output. `auth import`
rejects password persistence. Failure preserves the old profile. MFA/SSO/change-password stages
return `LOGIN_CHALLENGE_REQUIRED` (exit 4); interactive continuation is not implemented.

For an ephemeral user Client, set `WUYING_CREDENTIALS` to that JSON, or supply all three
`WUYING_ORGANIZATION_ID`, `WUYING_USERNAME`, `WUYING_PASSWORD`. These cannot be mixed with AK/SK,
AuthCode or an imported login tuple. Later user commands use the SDK's existing login/refresh owner.
Passwords are submitted once per Client lifetime; an explicit retry creates a new Client. Use the
same clientId when importing/exchanging and consuming a login tuple. Endpoint overrides for this
mode must use HTTPS. See the [unified login contract](../js-sdk/docs/统一Client与桌面创建.md#组织-id用户名和密码登录).

`wuying` lets humans and terminal Agents delegate natural-language tasks to an Agent
on an authorized Wuying remote desktop. It uses the public `@wuying-team/wuying-sdk` root
entry. It does not provide direct screenshots, mouse control, keyboard injection,
or a local shell executor.

## Install

Use an exact CLI version confirmed by the delivery team. After that version has
completed npm publication, install it with
`npm install -g @wuying-team/wuying-cli@<version> --registry=https://registry.npmjs.org`.
The separate `@wuying-team/wuying-sdk` package does not install the `wuying` command.
If the CLI version is not on npm yet, use the team's verified tarball or the formal
GitHub Release asset: check its package identity and SHA256SUMS before running
`npm install -g ./<cli-package.tgz>`. A successful CI build alone does not mean npm
publication has completed. Keep install scripts enabled for the bundled compatibility patches.

If the global npm prefix is not writable, install into a user-owned directory with
`npm install --prefix ./wuying-tools ./<cli-package.tgz>` and run
`node ./wuying-tools/node_modules/@wuying-team/wuying-cli/bin/wuying.mjs --help`.
The source-build instructions below are for maintainers with the complete repository.

Node **22.18+ on the 22 line, or 24.11+** is required. The storage dependencies may
require native build tools if no prebuilt binary exists for your platform.

```sh
cd packages/cli
npm ci --include=dev --prefix ../js-sdk
npm ci --include=dev --install-links
npm run build:sdk
npm test
npm link
wuying doctor --offline
```

`build:sdk` builds the sibling SDK in a temporary copy, runs its CJS/ESM smoke
checks, then updates only the CLI's installed SDK copy. It never rebuilds or
overwrites the SDK worktree's existing `dist` files. Runtime code imports only
`@wuying-team/wuying-sdk`, not SDK source internals. `src/sdk-build.json` records the
source revision, dirty-source flag, and bundled ESM digest.

## Credentials

### Alibaba Cloud OAuth administrator login

Use an interactive local terminal (Alibaba Cloud CLI >= 3.3.0 on PATH):

```sh
wuying auth oauth --profile admin --aliyun-profile wuying-admin
# Or reuse an OAuth profile already configured by aliyun:
wuying auth oauth --profile admin --aliyun-profile wuying-admin --reuse
wuying auth status --profile admin
wuying desktops start --profile admin --request-file target.json
```

The first command delegates browser sign-in/consent to `aliyun configure --mode OAuth`.
Its interactive prompts go to the terminal; Wuying stdout contains only the final JSON.
RAM users/roles need the official-cli OAuth application and assigned identities; see
[Alibaba Cloud OAuth setup](https://help.aliyun.com/zh/cli/oauth-credentials).
It does not grant permissions beyond the authorized RAM identity.
`--no-input` requires `--reuse`; headless callers can configure the official CLI separately.

Only `{"aliyunOAuthProfile":"wuying-admin","clientId":"sdk-client"}` is saved in the
Wuying profile. This JSON can also be imported using `auth import --stdin`, or supplied
through `WUYING_CREDENTIALS` / `WUYING_ALIYUN_OAUTH_PROFILE` without persistence.
The explicit OAuth reference is exclusive with all other credential modes. Environment
precedence still applies, so clear conflicting WUYING_* credentials when using saved profiles.

The pinned official Node credentials SDK owns OAuth/STS renewal in `~/.aliyun/config.json`.
The CLI installer applies a guarded response-field compatibility fix for credentials 2.4.7
so both the live service's PascalCase STS response and camelCase responses work.
Wuying does not copy its refresh/access tokens. That config must be a user-owned regular
private file (0600 on POSIX). Because the official provider rewrites the whole config,
the CLI serializes all its OAuth consumers, including different profiles/data directories.
Do not concurrently run other Alibaba Cloud tools that modify or refresh this official
config; external tools do not participate in this lock.
OAuth requires NODE_DEBUG and NODE_DEBUG_NATIVE to be unset; Node core HTTP diagnostics
can disclose credentials and cannot safely be disabled after process startup. The dependency's
httpx debug logging is excluded even when DEBUG=* is set.
Provider failures, non-OAuth profiles, expired STS or failed rotation persistence stop requests.
Cancellation prevents a delayed resource request; cleanup retains the lock until an
already-started official provider refresh finishes (its network timeout still applies).

OAuth authenticates administrator operations: create/wait/start/stop/reboot/reset/delete,
auth code and administrator Runtime scripts. It does not produce a Wuying user LoginToken
or directly enable ASP/Agent tasks. `auth oauth` verifies credential resolution, not ECD RAM
permissions; those are checked by the requested cloud API. `auth logout` removes only the
Wuying reference. To remove the official tokens, use
`aliyun configure delete --profile wuying-admin`; RAM consent remains separate.
OAuth integration is currently in the CLI and Node SDK; Go/Java keep their existing AK/SK entry.

### User and static key credentials

For automation, set `WUYING_CREDENTIALS` to a JSON object containing
`loginToken`, `sessionId`, `endUserId`, and optionally `clientId`/`loginRegionId`.
Alternatively supply `WUYING_AUTH_CODE`, or the three variables
`WUYING_LOGIN_TOKEN`, `WUYING_SESSION_ID`, `WUYING_END_USER_ID`.
`WUYING_CLIENT_ID` and `WUYING_LOGIN_REGION_ID` are optional.
Environment credentials take precedence and are never persisted by the CLI.
An authCode is one-use; do not reuse it in successive processes after exchange.

AK/SK administrator mode uses the same credential entry: `WUYING_CREDENTIALS`
may contain `{"accessKeyID":"...","accessKeySecret":"..."}` (optional `clientId`),
or set `WUYING_ACCESS_KEY_ID` and `WUYING_ACCESS_KEY_SECRET` together through your
credential provider. AK/SK cannot be mixed with user login fields, including
loginRegionId. Explicit `WUYING_CREDENTIALS` retains precedence over the separate
environment variables. Keys are never accepted as command-line arguments.
`auth import --stdin --profile admin` also accepts this JSON on POSIX, with the
same private plaintext-file contract below; `auth status` reports only the mode
(`oauth`, `aksk` or `user`), never the keys. Different profiles do not override environment
credentials: unset administrator environment credentials before using a user profile.

To retain a login locally on POSIX:

```sh
# Obtain credentials through your existing login flow; never paste them in chat.
your-credential-provider | wuying auth import --stdin
wuying auth status
wuying doctor
```

`auth import` stores credentials in a **plaintext 0600 file inside private 0700
directories**, not an OS keychain. The SDK remains the only credential refresher;
the CLI persists its refreshed snapshots every second and at normal shutdown.
An abrupt crash during rotation may require importing fresh credentials.
Windows v0.1 supports environment credentials; persistent import is rejected
because POSIX modes do not establish a Windows ACL. No automatic desktop-login
file scraping or auth bypass is built into the CLI. Browser login is available for
Alibaba Cloud administrator OAuth as described above.
`auth status` checks configuration only; `doctor` verifies authentication online.
`auth logout` removes local saved credentials, not environment variables or
remote sessions. It retains databases and request receipts.

Data defaults to `~/.config/wuying-cli`; override with `WUYING_CLI_HOME` or
`--data-dir`. Use `--profile <name>` to separate logins. Only one command per profile
may hold SDK connections at once. A dead process's lock is reclaimed only after
the OS confirms that PID no longer exists.

## Select, create, run

### ASP interactive desktop in a browser

Use an existing user login (organization/password, imported LoginToken tuple, or authCode):

~~~sh
wuying asp open --profile user --desktop <desktopId> --region cn-shanghai --output jsonl
~~~

The command launches the system browser and uses the SDK's public AspManager to render
the selected desktop, including WebSDK's interactive keyboard/mouse UI. This opens an
ASP desktop connection; it does not create an Agent conversation or run a script.
AK/SK profiles are rejected: obtain/import user credentials first. It does not use IM
discovery or an online doctor preflight. The desktop must already exist and be accessible.

Keep the CLI running while using the browser. Its default ASP lifetime is one hour;
explicit --timeout overrides it (1000..3600000 ms). Other commands retain their existing
timeout defaults. The browser must claim the one-time handoff within 60 seconds.
The profile lock is held for this foreground session, so another command using that
profile reports PROFILE_BUSY. Parallel work requires a separately authenticated profile.
Reloading the viewer does not reuse the handoff; close and open a new session.

The CLI first completes its existing user login and closes that Node Client. A loopback
server passes only the final user tuple to the browser's Client, which becomes the sole
refresh/ASP owner. For persistent profiles, updated tuple snapshots are saved through
the same CLI credential file; ephemeral environment credentials are never persisted.
No AK/SK or password is passed to the browser. The browser handoff uses a random local
capability in a URL fragment, removed from history immediately; it is not printed.
The server binds only 127.0.0.1, checks Host/Origin and authorization, serves no credential
in static HTML/JavaScript, and marks responses no-store. It exposes no cloud RPC proxy.
Legacy WebSDK uses origin-local applicationItem/connectType/regionId connection caches.
The viewer removes these compatibility keys at startup and after normal cleanup;
a renderer crash can leave browser cache data until the viewer is opened at that origin
again or the browser's site data is cleared. Other browser settings are preserved.

The browser's Disconnect button or closing the page ends the local session. Ctrl+C or
deadline closes the host and the browser's lifetime connection, causing AspManager stop
and Client close. Disconnecting does not stop/delete the cloud desktop or cancel an Agent
task. The command's final status:closed means this viewer lifetime ended. Connected state
is reported from AspManager's session status, not merely from opening a browser.
JSONL asp-session events contain local session ID, resourceId, regionId and status only.
Rendering/media stays in the browser; the CLI does not expose screenshot or synthetic
input APIs. Use a supported browser/WebRTC environment; live streaming still depends
on the actual desktop and Wuying service.

For an authenticated local GUI adapter, `asp open --viewer-fd 3` suppresses system
browser launch and writes `{schemaVersion:1,type:"asp-viewer",sessionId,url}` once
to inherited pipe 3. Spawn with an extra private pipe and keep the process alive;
stdout/JSONL still contains only bounded lifecycle metadata. Never print the
handoff URL or pass it through model tools or persisted GUI layout parameters.
Optional `--embed-origin dsh-app://app` (or an exact HTTP(S) loopback origin) allows
that application to frame the static viewer. It requires pipe 3 and preserves
all API Origin/Bearer checks. Disconnect or close the private child process to
release this viewer only; cloud desktop power and Agent tasks are unchanged.
If the renderer crashes or the lifetime socket is lost, the CLI releases hosting with an
unknown outcome rather than claiming a clean disconnect. Abrupt exits or interrupted
credential rotation can require fresh login; local streaming history is not persisted.

### Desktop provisioning and basic operations

`desktops create/wait/start/stop/reboot/reset/delete` and `auth code` call the
SDK's public root Client. `desktops create` may omit both input options to use
the SDK defaults. For an explicit request, and for all other commands in this group,
supply exactly one of `--request-file <path>` or `--stdin`; empty file paths are
invalid. The JSON object is at most 64 KiB and uses the SDK's camelCase fields.
The SDK owns permission checks, protocol selection, signing and resource waiting;
the CLI does not implement POP calls or a second resource state store.

| Command | User login | AK/SK administrator |
|---|---|---|
| `desktops create` / `desktops wait` / `auth code` | Unsupported | Supported |
| `desktops start/stop/reboot/reset` | 1002 | 0930 |
| `desktops delete` | Unsupported, no resource request | 0930 |

Creation JSON: `{"regionId":"cn-hangzhou","officeSiteId":"office-id","bundleId":"bundle-id","endUserIds":["user-id"]}`.
Target JSON: `{"regionId":"cn-hangzhou","desktopIds":["desktop-id"]}`.
Auth-code JSON: `{"endUserId":"user-id"}`. Full fields and batch limits follow
the [bundled SDK Client contract](../js-sdk/docs/统一Client与桌面创建.md).

```sh
# This example uses jq. Provider emits AK/SK JSON to stdin.
your-credential-provider | wuying auth import --stdin --profile admin
wuying auth status --profile admin
# Save acceptance before waiting, so the resource IDs survive a failed wait.
wuying desktops create --profile admin --request-file create.json > create-receipt.json
jq -n --arg regionId cn-hangzhou --slurpfile receipt create-receipt.json \
  '{regionId:$regionId,desktopIds:$receipt[0].data.desktopIds}' > target.json
wuying desktops wait --profile admin --request-file target.json
# Get a one-use authCode for the same assigned user:
set -o pipefail
wuying auth code --profile admin --request-file auth-user.json \
  | jq '{authCode: .data.authCode}' \
  | wuying auth import --stdin --profile user
wuying runtimes list --profile user
```

Run the user-profile steps with administrator environment credentials unset.
`auth code` intentionally writes the one-use credential to stdout; pipe it directly
to its consumer rather than a log. The root SDK remains the only login exchanger
and refresher. Administrator resource sessions do not initialize user databases,
exchange login tokens, open IM, or start credential-refresh/persistence timers.
User desktop operations also skip the IM preflight; they consume the SDK's existing
user login credential. Existing Agent task commands still require user credentials;
the online `doctor` checks that user/IM path, and does not verify AK/SK permissions.

For the matching profile, invoke `wuying desktops start --request-file target.json`
(likewise stop/reboot/reset/delete). `reset` accepts optional imageId for the
administrator; user mode requires it. No ImageId or OperateType is filled in when
omitted. Optional false values such as `osUpdate:false` remain false. Lifecycle
commands return `status:accepted`, not proof of completion. A rejected reset item
returns exit 5 / DESKTOP_REJECTED with the complete per-desktop acceptance receipt
in `error.details`; some other desktops may already have been accepted.
Creation alone supports `--wait`; separate `desktops wait` verifies creation only.
Combined `create --wait` may fail after creation was accepted without returning
its resource coordinates. Save a separate create receipt before waiting when
recovery is required. Order-only creation may have no desktop IDs yet.
These commands do not retry writes, split batches, or create task request journals.
Timeouts/interruptions retain unknown outcomes; inspect saved request/resource IDs
before another write. Configurable `WUYING_SALES_ENDPOINT` and
`WUYING_APP_STREAM_ENDPOINT` are passed to the SDK for environment-specific routing.

### Runtime command execution and events

`runtimes run-command` executes an administrator command through RuntimeManager;
`runtimes subscribe-command` resumes only result observation using a saved invokeId.
This release supports **AK/SK 0930 only**. User/1002 entry points return UNSUPPORTED;
they do not execute a command or fall back to an administrator API.

```sh
# command.json: {"regionId":"cn-hangzhou","desktopIds":["desktop-id"],
#   "type":"RunPowerShellScript","commandContent":"Write-Output hello"}
wuying runtimes run-command --profile admin --request-file command.json \
  --timeout 600000 --output jsonl
# observation.json: {"regionId":"cn-hangzhou","desktopIds":["desktop-id"],"invokeId":"saved-id"}
wuying runtimes subscribe-command --profile admin --request-file observation.json \
  --timeout 600000 --output jsonl
```

Both accept exactly one JSON file or `--stdin`, at most 64 KiB. The public SDK
validates command fields and batch limits. Execution never retries automatically.
The SDK queries DescribeInvocations and returns accepted/desktop/completed events;
JSONL wraps them as `{status:"event",type:"runtime-command",data:...}`. Desktop
output is a replacement snapshot with an explicit truncation flag, not a token delta.
The final result is completed/exit 0 only when every target succeeds. Any failed
target returns RUNTIME_COMMAND_FAILED/exit 5 with per-desktop results in error.details.
Query failures/timeouts preserve the receipt in error.details for read-only recovery;
inspect the accepted JSONL event promptly to retain the receipt across process crashes.
Ctrl+C, deadline, and subscription close do not call StopInvocation or cancel the
remote script. Do not repeat run-command to recover an unknown outcome.
Input script and returned output are not added to SDK diagnostic logs. JSONL/stdout
intentionally contain execution results; consumers control their storage.
The [bundled Runtime command contract](../js-sdk/docs/统一Client与桌面创建.md#runtime-命令执行与结果事件)
defines fields, int64 exit-code strings, polling/deadline bounds and output limits.

### Remote Agent tasks (natural language)

Keep the same profile/data directory when recovering an earlier task. The current
SDK does not guarantee full historical backfill into a fresh installation/profile.
A confirmed real test of `messages get` from a fresh profile returned
`SYNC_NOT_READY` (exit 6) for a conversation created under another profile;
the original profile successfully recovered the Turn and final answer. This is
not proof that the remote conversation/message is absent. Do not resend the task
to work around missing history. New conversations created through this CLI are
supported by the verified execution path.

```sh
wuying runtimes list
wuying agents list --runtime <runtimeId>
wuying models list --runtime <runtimeId> --agent <agentId>
wuying conversations create --runtime <runtimeId> --agent <agentId> \
  --name "Remote task" --mutation-id <stable-create-id>

wuying run --runtime <runtimeId> --conversation <conversationId> \
  --input-file ./task.txt --client-command-id <stable-request-id> \
  --no-input --output json --timeout 120000
```

For task text choose exactly one of `--text`, `--input-file`, or `--stdin`.
`--attach <path>` is repeatable: at most 16 local files, each 1 byte..10 MiB.
Task text is at most 1 MiB. A local path is never treated as a remote desktop path.
Use the Runtime and Agent selected by the user; the CLI never picks the first one.
List queries return a page with `items` and `nextCursor`; optional synchronization metadata and capabilities are preserved. Use --limit (default 50, maximum 100) and --cursor for continuation.
A `partial`, `initializing`, or `stale` snapshot is not authoritative absence.

`run` waits for the authoritative Turn terminal by default. `--no-wait` returns
after acceptance. Completed remote tasks have `status: completed`; acceptance alone
has `status: accepted`. Query commands use `status: succeeded`, meaning the query
completed, not that a remote task succeeded.

After a completed Turn, the CLI refreshes its message presentations through the
SDK's public API: `data.answers` contains the remote Agent answer blocks and
`data.resultCoverage` is `complete` or `partial`. A completed Turn with partial
result coverage does not prove the full answer has synchronized. Retry a read,
not the task. To retrieve a final message/process page explicitly:

```sh
wuying messages get --runtime <id> --conversation <id> --message <messageId>
```

```sh
wuying turns status --runtime <id> --conversation <id> --turn <id>
wuying turns wait --runtime <id> --conversation <id> --turn <id> --timeout 120000
wuying messages list --runtime <id> --conversation <id> --limit 50
wuying conversations history --runtime <id> --conversation <id> --all
wuying conversations archive --runtime <id> --conversation <id>
wuying turns cancel --runtime <id> --conversation <id> --turn <id>
```

`conversations history` calls public `resolveConversationRead` and
`listConversationHistory`, independently reading the authorized IM history. It
returns the original `binding`, history `projection` and opaque `nextCursor`, not
`messages list` or a fabricated execution-ready view. `--runtime` is the explicit
SDK read hint; inspect the returned binding for the actual authorized Runtime.
A history locator never grants mutation authority. SDK membership revocation,
wrong binding, unavailable history and expired cursors remain errors.

The SDK display cursor belongs to the original Client lifetime; a later CLI
process cannot restore that in-memory snapshot, even with the same profile.
Use `--all` to follow display pages within one Client (up to 128 pages, 1024
messages and 4 MiB). `--all` cannot be combined with `--cursor`; a budget,
continuity or SDK error emits no partial success. The default page still forwards
`--limit`/`--cursor` through the public SDK and preserves `CURSOR_EXPIRED`.
This independent history API does not repair local execution/presentation anchors
or make a new profile ready for execution.

`conversations archive` calls public `archiveConversation` once for the explicit
Runtime/Conversation. The SDK owns its mutation identity; the CLI adds no retry,
idempotency store or implicit task cancellation. A successful response is the
SDK acknowledgement, not a terminal-task or physical-resource cleanup proof.
For independent archived-state readback, use `conversations get --consistency refresh`.
An unknown archive result is never automatically resent.

Timeout, Ctrl+C, and `--no-wait` end local waiting without cancelling the remote
task. A cancellation acknowledgement can be `cancel_requested`; confirm the
terminal with `turns wait/status`. Remote cancelled/interrupted Turns return 130.
`run` saves the request intent before uploading/sending and the receipt after
acceptance. Retrying the same ID/input resumes an accepted Turn without sending
again; changed input conflicts. An intent without a receipt reports unknown and
is not automatically resent. Receipts contain request hashes and IDs, not task
text or duplicate task-state facts. They are partitioned by credential session;
after re-login use saved Turn IDs to query the result rather than replaying a run.

## Interactions

Unattended commands never prompt or auto-approve. Exit 4 includes a pending
permission/question and its `writeVersion`.

```sh
wuying interactions list --runtime <id> --conversation <id>
wuying interactions refresh --runtime <id> --conversation <id>
wuying interactions respond --runtime <id> --conversation <id> \
  --interaction <id> --expected-version <writeVersion> --option <optionId>
wuying interactions respond --runtime <id> --conversation <id> \
  --interaction <id> --expected-version <writeVersion> --answer-file ./answer.json
```

Question JSON is `{ "answers": [{ "questionId": "...", "optionIds": ["..."],
"text": "..." }] }`, or `{ "skip": true }` when skipping is supported. A `pending`
response still needs synchronization; do not repeatedly answer it.
After restarting, an interaction may have `DETAIL_NOT_SYNCHRONIZED` or no
`writeVersion`. `interactions list` recovers details before returning cards;
`interactions refresh` returns a recovery count and the cards from that same
Client in `data.interactions`. `respond` also recovers its own Client's ephemeral
details before submission, while preserving the supplied expected version.
`recovered: 0` is not proof that an interaction is resolved. Never invent a
version or option ID; recovery does not persist details into a second database.

## Output and exit codes

Default output is one JSON object. `--output jsonl` emits event objects followed
by a terminal result/error; `--output text` emits pretty JSON for human reading.
stdout contains results only; diagnostics use stderr. Streaming message objects
are snapshots, replaced by message ID; the CLI does not append snapshots as tokens.
An in-process run retains at most 1024 messages / 4 MiB; query history separately
if that limit is exceeded. Resumed waits report the matching messages in the
latest 100-message projection; use paginated history for a longer Turn.

```json
{"schemaVersion":1,"status":"accepted","outcome":"accepted","data":{"runtimeId":"...","conversationId":"...","turnId":"...","messageId":"...","clientMessageId":"..."}}
```

For list commands, the JSON result's `data` is a page: `data.items` and `data.nextCursor`. SubscriptionListener events and selected detail queries retain their declared SDK snapshots. Errors include `code`, `outcome`, optional
`traceId`, and safe recovery IDs; raw upstream error bodies are not printed.

| Exit | Meaning |
|---|---|
| 0 | Command succeeded or request accepted; inspect status/Turn |
| 2 | Invalid command/input |
| 3 | Authentication/authorization failure |
| 4 | Pending interaction requires a decision |
| 5 | Execution, local storage, dependency, or other failure |
| 6 | Timeout, unknown outcome, offline or synchronization not ready |
| 130 | Local interruption or remote cancellation/interruption |

`--timeout` is milliseconds, 1000..3600000. SDK ordinary calls are capped at
120000 ms; the task wait can extend to one hour.

## Connect Codex

```sh
wuying codex install
# Or install only for one project:
wuying codex install --scope project --project-dir /absolute/project
```

This installs all three bundled Skills in `~/.agents/skills` or the chosen project's
`.agents/skills`, including their supporting references and an absolute CLI fallback:

| Skill | Use |
|---|---|
| `wuying-cli` | Install/build/authorize the CLI, create and continue conversations, read results and recover interrupted tasks |
| `wuying-cloud-resources` | Create/manage desktops, interpret acceptance and reset receipts, obtain an AuthCode with administrator credentials |
| `wuying-remote-desktop` | Select an authorized Runtime/Agent, delegate a task, recover results and handle pending interactions |

For example, ask `$wuying-cloud-resources` to start explicitly identified desktops
using your chosen profile, or `$wuying-remote-desktop` to run a task in a selected
Runtime. A new chat may be needed for discovery. Installation does not configure
credentials or grant resource permissions. It does not change permissions, models,
config.toml or MCP settings.

All destinations are checked before updating any Skill. Re-running the command
updates CLI-managed copies and preserves unrelated files; an unmanaged directory or
linked managed file causes a conflict instead of being overwritten. The JSON result
lists all three installed Skill paths; the legacy singular `skillPath` still points
to `wuying-remote-desktop`. To upgrade, install the matching new CLI package,
then re-run the command. No credentials or machine paths are shipped in the Skill source.

Other Skill-capable Agent hosts can load the complete directories under `skills/`
using their own installation mechanism. Install the CLI in the Agent's execution
environment and check its `--help`; only the Codex installer is automated here.

The remote-desktop Skill also includes its cloud-operations reference for browser ASP, OAuth, desktop management and administrator scripts. Resource commands skip the Agent/IM discovery preflight. All three Skills are installed together, including all referenced instruction files.

The general `wuying-cli` Skill is maintained in this CLI package under
`packages/cli/skills/wuying-cli/` and included in npm/tgz releases. Other hosts can
copy that complete directory from the installed package; Gateway is not a second source.

See [official local Skill discovery](https://learn.chatgpt.com/docs/build-skills).

## Release and verification

```sh
npm run pack:release
# Copy the resulting wuying-team-wuying-cli-0.1.0.tgz to the customer:
npm install -g ./wuying-team-wuying-cli-0.1.0.tgz
```

The SDK is bundled because the current SDK version is not available in the
configured registry. Other npm dependencies (including native SQLite/canvas)
must be downloadable at install time; this is not an offline installer.
After the SDK has an official registry release, replace the local file dependency
with the validated version while retaining tarball-install tests.

`npm test` covers command contracts, recovery/no-resend, interaction behavior,
profile isolation, redaction, Codex installation, cross-process disk persistence,
and the actual SDK's business/IM storage against the persistent adapter.
Read [CONTRACT.md](CONTRACT.md) for ownership and compatibility details.

CI 在旧 glibc 镜像上显式源码编译并验证 SQLite 默认加载路径；仅设置
`npm_config_build_from_source` 不能覆盖 better-sqlite3 13 的包内预编译优先级。
构建前置条件、重现命令及平台验证边界见 [CI 说明](../../.aoneci/README.md)。

列表查询统一使用 `limit` / `cursor`，返回 `items` / `nextCursor`，默认每页 50 项，最多 100 项。详见[列表分页](https://wuying-sdk.mintlify.app/domain-model/page)。

会话读取统一使用 `conversations get --runtime <id> --conversation <id>`；默认 cache，可通过 `--consistency refresh` 刷新。订阅统一使用 SDK 的 `subscribe*` 或脚本结果命令 `runtimes subscribe-command`；返回 Subscription，通过 unsubscribe() 停止本地订阅。


### 默认创建桌面

```sh
wuying desktops create --profile admin
```

不提供请求文件时由根 SDK 使用默认配置：上海、当前账号默认办公网络、4核8GiB Windows Server 2025 可用系统模板、1台。需要创建就绪结果时增加 `--wait`；显式请求 JSON 仍可覆盖默认项。无 endUserIds 时不自动分配普通用户。模板目录读取需要管理员的 DescribeBundles 权限，无匹配项不改用其他系统或规格。
