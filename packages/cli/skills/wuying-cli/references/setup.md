# 安装、构建与授权

## 选择安装方式

先复用客户已安装且具备本次任务所需命令的 CLI；缺失或需要升级时，优先安装已正式发布并验证的 npm CLI 精确版本。npm 未发布或不可用时下载交付的 CLI `.tgz`；只有收到完整源码且需要定制/构建时才走源码路径。Skill 本身不包含 CLI、Node、凭据或原生依赖。

远程安装包地址与 SHA-256 见 [发布记录](distribution.json)；客户明确提供其他版本时使用其指定来源并记录实际版本。下载后先验证摘要和包名，再安装。不把公开文档仓库当作完整源码包，不假设 npm `latest` 已发布当前功能。

2026-12-24 核对：公共 npm 已有 `@wuying-team/wuying-sdk@1.0.1`，但 `@wuying-team/wuying-cli` 返回 404。SDK 包没有 `wuying` 命令入口，不能替代 CLI。本记录默认仍指向已验证的 OSS CLI 包；发布流水线支持或构建成功不等于 npm 版本可用。

## Node 与目标平台

CLI 适配 Node `^22.18.0 || >=24.11.0`，Node 23 不满足。先检查 `node --version`、`npm --version`。不满足时优先使用客户现有版本管理器，例如已配置 nvm 的终端运行 `nvm install 22`、`nvm use 22`；其他系统使用已有包管理器或 [Node 官方安装入口](https://nodejs.org/en/download)。安装后在 Agent 实际执行环境再次检查版本，不只验证用户终端。

需要编译原生依赖时，macOS 使用 Xcode Command Line Tools；Linux 使用本发行版的 Python 3、make、C/C++ 工具链；Windows 使用 Python 3 和 Visual Studio C++ Build Tools。仅在安装日志显示需要时补装，不能关闭安装脚本掩盖失败。

## 从 npm 安装已发布版本

仅当客户指定或正式交付记录确认了 npm CLI 版本时执行；`WUYING_CLI_VERSION` 是该精确版本，不是 SDK 版本。先查询元数据，再确认包名、版本、`bin.wuying` 和 engines 与本机相符：

```sh
npm view "@wuying-team/wuying-cli@$WUYING_CLI_VERSION" \
  name version bin engines dist --json --registry=https://registry.npmjs.org
npm install --prefix ./wuying-tools --save-exact \
  "@wuying-team/wuying-cli@$WUYING_CLI_VERSION" --registry=https://registry.npmjs.org
node ./wuying-tools/node_modules/@wuying-team/wuying-cli/bin/wuying.mjs --version
node ./wuying-tools/node_modules/@wuying-team/wuying-cli/bin/wuying.mjs --help
```

元数据查询失败时先判断 404、网络或权限原因，不安装相似名称的包，不把 SDK 版本填入 CLI。确认正式 npm 版本及其命令后才安装；npm 会校验 registry integrity，交付记录另有 SHA256 时也核对其指定原包。全局 prefix 可写且客户需要 `wuying` 入口时可将安装命令改为 `npm install -g`。保留 postinstall；不要使用 `--ignore-scripts` 绕过原生依赖或兼容补丁。

## 远程下载和安装 tgz

从发布记录读取 `packageUrl`、`sha256`。以下 POSIX 示例中，`WUYING_CLI_PACKAGE_URL` 是该 HTTPS 地址，`WUYING_CLI_SHA256` 是该记录中的摘要，由 Agent 赋值；不是客户密钥。

```sh
mkdir -p ./wuying-download
curl --fail --location --proto '=https' --proto-redir '=https' \
  --output ./wuying-download/wuying-cli.tgz "$WUYING_CLI_PACKAGE_URL"
node --input-type=module -e '
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
const actual=createHash("sha256").update(readFileSync(process.argv[1])).digest("hex");
if(actual!==process.argv[2]) throw new Error("CLI package checksum mismatch");
console.log("SHA-256 OK");
' ./wuying-download/wuying-cli.tgz "$WUYING_CLI_SHA256"
tar -xOf ./wuying-download/wuying-cli.tgz package/package.json
npm install --prefix ./wuying-tools ./wuying-download/wuying-cli.tgz
node ./wuying-tools/node_modules/@wuying-team/wuying-cli/bin/wuying.mjs --version
node ./wuying-tools/node_modules/@wuying-team/wuying-cli/bin/wuying.mjs --help
```

先检查上一个命令成功再继续，不能在摘要不符、包名不是 `@wuying-team/wuying-cli` 或下载到错误页面时安装。保留 npm 安装脚本，以应用随包兼容补丁。Windows 可用 PowerShell `Invoke-WebRequest -Uri $WuyingCliPackageUrl -OutFile .\wuying-cli.tgz`、`Get-FileHash -Algorithm SHA256 .\wuying-cli.tgz` 核对同一摘要，再执行 npm 安装和 `node` 确定路径入口。

上述本地 prefix 避免依赖全局权限。客户需要全局入口且 npm global prefix 可写时，可改为 `npm install -g ./wuying-download/wuying-cli.tgz`，然后 `wuying --help`。若 EACCES，使用用户可写 prefix，不自动 sudo。记录完整安装位置；后文 `wuying` 可整体替换为上面的 `node /完整路径/.../bin/wuying.mjs`。

包内带 SDK，npm 仍需下载其他依赖；这不是完全离线安装包。不同 OS/架构在各自目标机器安装，不能复制 macOS 的 node_modules 到 Windows/Linux。

## 升级已有安装

在 Agent 实际执行命令的环境中确定现有入口、安装位置和版本，再安装指定新版本，避免 PATH 仍命中旧包。复用现有 profile、`--data-dir`、会话 ID 和任务回执，不删除数据目录或通过重新登录代替升级。CLI 自带对应 SDK，不单独更新其 node_modules 内的 SDK。升级后核对 `--version`、任务涉及的子命令 `--help` 和 offline doctor；通过后再按需验证在线授权。不要为了升级自动取消或重发未完成任务。

## 从完整源码构建

确认源码根目录同时含 `packages/cli/package.json`、`packages/js-sdk/package.json` 和锁文件，再进入 CLI 目录。不要把示例目录名当作已经存在的路径。

```sh
cd /客户提供的完整源码根目录/packages/cli
npm ci --include=dev --prefix ../js-sdk
npm ci --include=dev --install-links
npm run build:sdk
npm test
node bin/wuying.mjs --help
```

`build:sdk` 使用临时副本构建兄弟 SDK，通过 CJS/ESM smoke 后更新 CLI 安装的 SDK；不覆盖兄弟源码树的 dist。它会更新 CLI 的 `src/sdk-build.json` 构建来源记录。不要删除锁文件、替换本地 SDK 为未知 npm 版本或把 SDK 私有源码作为运行入口。需要分发包时执行 `npm run pack:release`，用其实际生成文件名安装；不自动 npm publish。

## 本地验证与 Skill 放置

执行 `wuying doctor --offline` 检查 SDK 加载、WebSocket 和本地存储；`onlineChecked:false` 是预期，不证明授权或远端可达。`--data-dir` 应指向当前用户私有可写目录，POSIX 新目录 0700。

本技能由 CLI 仓库的 `packages/cli/skills/wuying-cli/` 维护，随 CLI npm/tgz 包分发。安装 CLI 后执行 `wuying codex install`，会连同原有 `wuying-cloud-resources` / `wuying-remote-desktop` 一起安装本技能，并生成当前 CLI 的绝对路径入口；项目模式为 `--scope project --project-dir /绝对项目路径`。

其他宿主可从已安装 CLI 的 `skills/wuying-cli/` 完整复制到其支持的技能目录，保留 references 和 agents；Codex 的用户目录为 `~/.agents/skills/wuying-cli/`，项目目录为 `.agents/skills/wuying-cli/`。遵守宿主安装机制，不覆盖其他同名自定义技能。旧版 CLI 安装器可能只安装原有两个技能，此时先核对已安装版本是否带有本技能，再按宿主机制复制或升级。

旧的手工复制目录没有 CLI 托管标记时，`codex install` 会返回 `CONFLICT`。保留原副本，按宿主机制迁移；不要靠补写托管标记或删除目录绕过保护。

## 会话授权：使用用户身份

先用 `wuying --profile user auth status` 看模式/来源，不读取凭据正文。有可用用户身份时复用，无需再次登录。否则按客户已有凭据方式选择一种：

| 方式 | 通过保密源输入的 JSON / 变量 | 入口 |
|---|---|---|
| 组织账号密码 | `organizationId`、`username`、`password`，可选 `clientId`、`loginRegionId` | POSIX `auth login --stdin` |
| 现有登录元组 | `loginToken`、`sessionId`、`endUserId`，可选 `clientId`、`loginRegionId` | POSIX `auth import --stdin` 或环境 |
| 一次性授权码 | `authCode`，可选 `clientId`、`loginRegionId` | POSIX `auth import --stdin` 或环境 |

例如，`credential-provider` 代表客户已有保密输出程序，须替换为实际来源，不能直接照抄为 CLI 子命令：

```sh
credential-provider | wuying --profile user auth import --stdin
# 若输出的是组织账号密码 JSON，改用：
credential-provider | wuying --profile user auth login --stdin
wuying --profile user auth status
wuying --profile user doctor
wuying --profile user runtimes list
```

不要让秘密经过聊天、命令行参数、`echo`、shell history 或调试日志。`auth login` 在线交换，只保存最终登录元组；组织 ID 是 LoginIdentifier，不是办公网络 `officeSiteId`。`auth import` 不保存密码，也不会立即证明登录有效。authCode 一次性使用，不要放在跨多个进程反复使用的环境中；POSIX 持久化 profile 会由 SDK 交换并保存更新后的登录元组。

无人值守和 Windows 由宿主安全注入 `WUYING_CREDENTIALS`（上述某一完整 JSON），或某一种完整组合：

- `WUYING_LOGIN_TOKEN`、`WUYING_SESSION_ID`、`WUYING_END_USER_ID`；
- `WUYING_ORGANIZATION_ID`、`WUYING_USERNAME`、`WUYING_PASSWORD`；
- 首次交换用 `WUYING_AUTH_CODE`。

可选 `WUYING_CLIENT_ID`、`WUYING_LOGIN_REGION_ID`。显式 `WUYING_CREDENTIALS` 优先于分散变量，环境优先于保存的 profile；身份模式互斥，不要混用。沿用申请授权时的 clientId。Windows 本版拒绝凭据持久化导入/登录保存，使用宿主环境，不绕过权限检查。环境模式不保存刷新元组，跨进程恢复由宿主提供有效材料，不能反复消费同一 authCode。

POSIX profile 为私有 0700 目录和明文 0600 凭据文件，不是钥匙串。SDK 是唯一刷新者，CLI 保存刷新快照；异常退出可能需重新授权。不要通过复制同一份可刷新凭据启动并行 owner。

`LOGIN_CHALLENGE_REQUIRED`（exit 4）表示 MFA/SSO/改密流程，本版不能继续。告知客户完成其正式登录流程，通过保密入口提供支持的最终材料，不重试密码循环，不调用 interactions。

## 管理员授权及转入用户身份

仅需要资源管理时才使用管理员身份。OAuth 需要已安装官方阿里云 CLI >=3.3.0，并由客户在交互终端完成浏览器授权：

```sh
wuying --profile admin auth oauth --aliyun-profile wuying-admin
# 已完成官方 OAuth 配置时，无交互复用：
wuying --profile admin --no-input auth oauth --aliyun-profile wuying-admin --reuse
```

RAM 应用分配/权限须已具备。凭据由官方 provider 在私有 `~/.aliyun/config.json` 刷新，Wuying 仅保存引用；不要并发运行其他会改写/刷新该配置的工具，OAuth 时取消 `NODE_DEBUG` / `NODE_DEBUG_NATIVE`。AKSK 可由宿主注入 `WUYING_CREDENTIALS` 的 `accessKeyID` / `accessKeySecret` 或 `WUYING_ACCESS_KEY_ID` / `WUYING_ACCESS_KEY_SECRET`，POSIX 也可保密 stdin 导入 admin profile。它们不直接支持 Agent 会话/ASP。

需要代表已分配普通用户取得 authCode 时，先准备 `auth-user.json`：`{"endUserId":"实际已授权用户ID"}`。POSIX 可用以下管道，需已有 jq；为避免两个进程的环境凭据覆盖不同 profile，在清除相冲突凭据的受控子进程环境执行：

```sh
set -o pipefail
wuying --profile admin auth code --request-file ./auth-user.json \
  | jq -e '{authCode: .data.authCode}' \
  | wuying --profile user auth import --stdin
```

`auth code` stdout 含秘密，只直接交给消费者，不记录。使用自定义 clientId 时，管理员申请与用户导入/消费保持一致。之后以 user profile 执行在线 doctor 和会话操作；不因为聊天授权失败而自动扩大 RAM 权限。

`auth logout` 仅删除本地 Wuying 保存材料，不撤销远端令牌、不清父进程环境、不删除任务回执/数据库；OAuth 官方配置和 RAM 同意仍存在。不要把登出当作取消远端任务。
