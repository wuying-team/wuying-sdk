# JS OpenIM 退役与迁移

日期：2026-10-15。基线：feature/gateway-im-optimzie 的 b913ebd。
用户确认仅删除 JS SDK 的旧 OpenIM 及依赖它的 Legacy 接口。影响为 HIGH（human accepted）。

## 保留点与范围

远程 annotated tag `js-pre-openim-removal-20261015` 指向 b913ebd，保存完整删除前源码和产物。
Git 迁移仅影响 wuying-sdk-nodejs；Go SDK、agent-im-client-go 及其他任务的 Go 中继工作区改动不纳入。
不删除或迁移任何用户数据库、旧群、历史消息，也不修改服务端协议或权限。

## 当前公开入口

完整接入与交互语义见 [JS-新版交互接入](JS-新版交互接入.md)。

```ts
import { Client } from '@wuying-team/wuying-sdk';
const client = Client.create({ loginToken, sessionId, endUserId });
const agents = await client.buildAgentManager({});
const conversations = await client.buildConversationManager({});
const resources = await client.buildAttachmentManager({});
const cloud = await client.buildRuntimeManager({});
// 新版业务请求仍使用 runtimeId + conversationId；发送走 Runtime 控制中继。
// 文本、消息、Turn、审批与资源订阅使用各 Manager 的现行方法。
await client.close();
```

新版 agmessage 内部维护消息和控制连接，未公开 JS 子包。SDK 不直连原生 IM 管理接口。
IM Token 仍通过既有认证 owner 的 getIMCredentials 取得；删除旧 SDK 不等于删除取票 API。
新版 IndexedDB 名称、身份分区、序列、恢复与业务事实投影保持原合同。

## 删除内容与迁移

| 删除内容 | 后续使用方式 |
| --- | --- |
| @openim/wasm-client-sdk、WASM/CDN loader、旧消息路由、全局事件中心与 IM Manager | 新版 Agent IM 内部连接；调用方不初始化底层 OpenIM |
| buildLegacyAgentManager、buildLegacyConversationManager、对应公开类 | buildAgentManager/buildConversationManager，按新版 DTO 迁移 |
| buildSingleAgentManager、Session、旧 Session 消息/模型便捷函数 | 明确选择 Runtime/Agent，创建 Conversation，使用会话 Manager |
| imClient、全局 subscribeEvent/listSubscriptions、旧事件过滤器 | subscribeMessages/subscribeTurn/subscribeExecutionActivity 等显式业务订阅 |
| 旧 roundId/is_run_final、流式拼接器 | sendMessageStream 的 accepted、异步迭代和 result |
| 旧 CreateAgentIMGroup/DismissAgentIMGroup 封装 | 业务会话由 Gateway 创建；归档不等于删除，不提供伪删除兼容 |
| businessDataMode、imDataDir、imPlatformId 旧配置 | 显式报 retired configuration；新版业务不提供假成功或自动回退 |
| 旧单/多 Agent HTML、旧模拟 Node 示例及其发布副本 | 当前 V3/relay 示例与新版根入口；ASP 示例继续保留 |

新版没有等价的旧合并/组合消息、旧群解散、SingleAgent 自动欢迎语/找会及通用过滤 API；
它们随旧接口停止支持，不把文本/归档冒充等价实现。旧群 ID 不转换为新的 Conversation ID。
原公开低层 Session/Message/Event DTO 不再导出。新版 Message 等 DTO 的合同未变。

## 独立云 API 不随 IM 删除

RuntimeManager 提供授权执行环境目录及云资源操作。构造与云资源操作不会连接 IM；环境目录沿用根 Client 的统一业务服务：

- listRuntimes：统一的授权执行环境目录；底层 ListAgentInstances 为内部云 Action，不公开旧列表的关键词、分页或 FOTA 扩展参数。
- approveFotaUpdate、generateSceneUrl：保留既有云参数与行为。
- describeCreditPackageAgents/describeCreditUsageInfo：保留旧可选参数/default，亦可使用独立 CreditManager（后者要求更明确的查询范围）。

SkillManager、CreditManager、ASP 与云盘/知识库接口保留。
云 Skill 安装使用独立接口；会话模型选择使用 ConversationManager.setConversationConfigOption；旧 Channel Group 模型写入入口已移除。
CloudBusinessError 为云错误类的明确名称；LegacyBusinessError 仅保留同一云错误类的兼容别名，
与已删除的旧 IM Manager 无关，不构造旧连接。
保留 skillEnable/skillDisable 的纯云调用注册，不保留 Session 全局路由注册。

## 构建、日志与验收

npm run build 输出 root-only Node CJS/ESM/声明和浏览器 bundle，清理旧子目录；
npm run release（release:v2、release:sh、standalone 同样委托新打包脚本）仅打包当前 SDK、ASP 示例、新版交互组合示例和当前接入/迁移文档。
SDK Node 类型声明不再引用旧 IM。旧发行目录会被干净重建，tag 可恢复原版。

验证覆盖：类型检查、保留业务/云 API 测试、新增退役 API 断言、凭证刷新与关闭、
纯云列表/资料/FOTA/场景 URL、根 CJS/ESM 产物、浏览器构建及 npm 包边界。
删除的测试随被退役的实现移除；保留云 API 和新 IM 的测试不因数量减少视为覆盖减少。
不执行真实环境群删除、消息发送、FOTA 或在线联调；本地测试不是这些服务端能力的验收。

没有新增正文/Token/逐 delta 日志；原生 SDK 自身日志随实现删除。
新 IM 的原有低频连接/请求/错误记录保持，外部采集和 SLS 未在本次重新验收。
