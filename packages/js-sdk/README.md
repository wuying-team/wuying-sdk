# 无影 Node.js SDK

`@wuying-team/wuying-sdk` 提供无影登录态鉴权、AI 云电脑的 Agent 与 Conversation 接口，以及技能、积分、文件空间和知识库相关接口。新版会话通信使用 IMServer 中转，不要求调用方直接使用 OpenIM。

## API 文档

[消息合批升级与接入变更指南 V1](docs/消息合批升级与接入变更指南-V1.md) 说明本轮普通 Web/Node 无需改发送接口、机器适配的默认开关与存储前提、可选优化及版本验收。它随 npm 包提供，不新增公开机器构造入口，也不要求业务手工组批。

[群目录分页与元数据对账接入指南 V1](docs/群目录分页与元数据对账接入指南-V1.md) 说明按需分页、按 AG 原始会话 ID 过滤、单群同步和可配置低频对账。它不替换本地业务会话列表，也不改变热点五群 Ready 和消息确认语义。

新版对客接口统一维护在 [Node.js SDK API V3](docs/NodeJS-SDK-API-V3.md)。该文档说明入参、返回值、订阅、错误处理和旧版迁移规则。V3 指接口代际，npm 包版本以 `package.json` 为准。

[V1 到 V3 迁移接口对照](docs/V1-V3-迁移接口对照.md) 区分直接复用与真实变更；[API 核验记录](docs/NodeJS-SDK-API-V3-核验记录.md) 记录逐方法、逐字段校验与生产实现限制。

[流式消息接入指南 v1](docs/流式消息接入指南-v1.md) 给出 `streaming` / `onStreamEvent` 接入、顺序补拉、结束水位、限制和升级示例；它不改变业务 `sendMessageStream` 的语义。上述接入文档随 npm 安装包附带，交付 ZIP 时也应包含。

## 安装首版包

首版计划在公共 npm 发布 `@wuying-team/wuying-sdk@1.0.0`，并在 GitHub Release 提供同一公共 `.tgz`、`manifest.tsv` 与 `SHA256SUMS`。以下命令仅供发布后使用；目前处于发布准备阶段，不保证包或 Release 已上线。下载附件时先核验三份文件的摘要，文件名以 `npm pack --json` 与清单为准。

```bash
npm install @wuying-team/wuying-sdk@1.0.0 --registry=https://registry.npmjs.org
# 或校验同一 Release 附件后安装实际 .tgz
npm install ./wuying-team-wuying-sdk-1.0.0.tgz
```

### 内网 anpm 安装（计划发布）

内网由相同公共基线派生 `@ali/wuying-sdk`，不是公共包的同名替换。发布后内部使用者可执行：

```bash
tnpm install @ali/wuying-sdk@1.0.0 --registry=https://registry.anpm.alibaba-inc.com
# master 预览版通过 next 安装，不把它当作正式 latest
tnpm install @ali/wuying-sdk@next --registry=https://registry.anpm.alibaba-inc.com
```

内网导入使用 `import { Client } from '@ali/wuying-sdk'` 或 `require('@ali/wuying-sdk')`；公共导入保持下方路径。迁移渠道时显式卸载原依赖并修改 import，不在同一项目中将两者视为同名依赖互换。内网认证尚待官方非交互方案确认，真实发布入口保持关闭。

支持 CommonJS、ES Modules 和 TypeScript 类型声明：

唯一公开入口为 `@wuying-team/wuying-sdk`。旧 `/mindcenter`、`/ag-message`、`/relay` 和包内 `dist` 子路径均不导出。`LegacyAgentManager`、`LegacyConversationManager`、`SingleAgentManager`、旧 Session / Message 合同及其 Client 工厂已退休。云实例列表、资料、FOTA、场景 URL 与兼容积分入口改用 `buildRuntimeManager()`；新版会话仍使用 Agent / Conversation / Resource Manager。云错误类为 `CloudBusinessError`，`LegacyBusinessError` 仅是该云错误类的兼容别名。

```js
// ES Modules
import { Client } from '@wuying-team/wuying-sdk';

// CommonJS
// const { Client } = require('@wuying-team/wuying-sdk');

const client = Client.create({ authCode: process.env.WUYING_AUTH_CODE });

// 已有登录态时，可以改为传入 loginToken、sessionId 和 endUserId。
// loginToken 优先于 authCode；无效登录态不会自动回退到 authCode。

// 根据所需功能创建 Manager；具体方法与运行前提见 API 文档。
// const agents = await client.buildAgentManager({});

await client.close();
```

不要在日志中输出 authCode、LoginToken 或 IMToken。切换用户之前应关闭旧 Client，不能在全局单例上直接替换凭据。

`ClientOptions.loginRegionId` 可选。有值时透传至 IM 凭证兑换 `ConsumerUserGetExtToken`、授权 Runtime 目录 `ListAgentInstances` 及 RuntimeData 查询；RuntimeData 原已透传，本次没有为 `GetStsToken` / `RefreshLoginToken` 新增该参数。应用应提供登录流程确认的登录服务地域，不能用目标 Runtime 的设备地域代替。未提供时保持省略，SDK 不从 Runtime 或设备信息猜测地域。

## Node.js 运行范围

包支持 Node.js `>=22.12.0`，支持 CJS（CommonJS）与 ESM（ECMAScript Modules）两种模块导入格式；Node 18/20 不再属于支持范围。本地及两侧 CI（Continuous Integration，持续集成）构建基线为 `22.22.2`，兼容检查覆盖 `22.12.0`、`22.22.2` 和 Node 24。构建保留 `target: 'node18'` 的语法输出目标，这不代表仍支持 Node 18。导入和打包成功不代表所有业务接口在纯 Node.js 中开箱即用：

- 登录态处理和云 HTTP 接口与设备消息同步是不同链路。
- 新 Agent、Conversation、Resource 的同步链路需要 IndexedDB；Node.js 不内置 IndexedDB。
- 该链路使用全局 WebSocket；受支持的 Node.js 默认提供原生实现。升级 Node 不会自动补齐 IndexedDB 或改变消息协议与重连规则。
- 消息协议的哈希与完整性校验还需要可用的 WebCrypto。
- 没有满足存储、传输或下游能力前提时，接口会返回明确错误，不提供模拟成功结果。
- `fake-indexeddb` 仅用于离线测试，不是生产持久化方案。

各接口的能力前提、部署依赖和支持范围见 API 文档。旧 OpenIM / Session 兼容链路已删除；`imDataDir`、`imPlatformId`、`businessDataMode` 会报告退休配置错误。新增 Web API 说明见源码仓库 [Web 会话操作](docs/JS-Web会话操作与交互.md) 和 [Web 六项接入说明](docs/JS-Web六项接入能力交付说明.md)，本轮尚未把全部新接口同步到 V3 正文；这些内部参考不随本地对客包附带，不能把其中历史验收当成本轮结果。

## 本地验证和打包

```bash
npm run typecheck
npm run build:node
npm run test:smoke
node scripts/build-delivery-bundle.mjs --output artifacts/nodejs-sdk-YYYYMMDD-reviewed
```

`build:node` 只生成 Node.js 产物，不重建浏览器 Demo。测试交付请一并保留包的校验值、源码版本和验证记录；本地打包不会发布到 npm。

完整交付脚本按顺序完成离线 npm 打包、空缓存安装、根入口 CJS/ESM 与 TypeScript 消费验证、文档示例检查和 ZIP 展开校验。输出目录必须是尚不存在的 `artifacts` 直属子目录。离线包验证不调用真实服务。

开发阶段已在新登录态下完成 IM 凭证兑换和授权 Runtime 目录查询，仅覆盖该身份和请求链路。此前 `NOT_LOGIN` 异常未稳定复现，本交付不能作为原线上异常已修复的证据，也不表示真实 Gateway 的 Agent、会话、消息、审批、附件或恢复已完成全链路验证。测试来源及边界见 [API 核验记录](docs/NodeJS-SDK-API-V3-核验记录.md) 和交付包 `validation`。


## RuntimeManager 首版职责

首次对外版本统一使用 RuntimeManager 管理环境目录、宿主能力及云实例资源；AgentManager 只保留 Agent 相关操作。旧 Manager、旧工厂与被迁移的移动方法名不提供兼容别名。接口、标识边界与制品要求见 [RuntimeManager 合同](../../docs/design/manager/runtime_manager.md)。当前为本地源码稿，尚未发布。

当前首版 Runtime 目录：`const { items: runtimes, nextCursor } = await runtimeManager.listRuntimes(ctx)` 返回当前页 Runtime 和下一页游标；观察仍返回携带同步状态的快照，未加载或认证失败按错误返回，不用空数组掩盖失败。

列表查询统一使用 `limit` / `cursor`，返回 `items` / `nextCursor`，默认每页 50 项，最多 100 项。详见[列表分页](https://wuying-sdk.mintlify.app/domain-model/page)。

默认创建桌面无需传办公网络或模板：Node 使用 `await admin.create()`。默认上海、服务端默认办公网络、4核8GiB Windows Server 2025 可用系统模板；省略等待选项仍返回受理结果。详见[默认创建合同](docs/统一Client与桌面创建.md#最简默认创建)。

### 对外 API 边界

统一 Client 提供 AK/SK 管理员与用户态入口。CloudClient/doRPC、独立 getAuthCode 和 IM 凭据读取不作为对客 API；管理员票据从 `admin.getAuthCode` 获取，登录态自动续期由 SDK 内部管理。
