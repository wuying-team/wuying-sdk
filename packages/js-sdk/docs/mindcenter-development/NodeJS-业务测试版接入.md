# Node.js业务测试版接入

本版保持正式Client和Manager入口，仅模拟尚未接通的Agent、Conversation业务下游。不是MockClient，也不替换身份鉴权。

```js
import { Client } from '@aliyun/wuying-sdk';
const client = Client.create({ authCode }, {
  clientId: 'sdk-client',
  businessDataMode: 'mock',
});
try {
  const agents = await client.buildLegacyAgentManager({});
  const result = await agents.listAgents({}, { runtimeId: '目标RuntimeId' });
  const conversations = await client.buildLegacyConversationManager({});
  const created = await conversations.createConversation({}, {
    runtimeId: result.runtimeId, agentId: result.agents[0].agentId, name: '测试',
  });
  console.log(created);
} finally { await client.close(); }
```

## 鉴权与边界

- authCode仍请求GetStsToken和RefreshLoginToken；业务调用等待登录就绪，鉴权失败不返回模拟成功。
- 已有LoginToken初始化保持原语义（本地导入，并非立即向服务验证token）；优先级和刷新不变。
- businessDataMode为第二个参数中的业务配置，默认live；mock启用时有日志提示。同一单例不可静默切换模式，需close重建。
- mock仅影响新listAgents/listAgentModels和Conversation接口。旧ListAgentsOld、Session及其他旧方法仍可能调用真实服务，不属于模拟范围。
- 模拟查询接受调用者提供的非空RuntimeId，返回fixture-agent/fixture-model，不验证该Runtime真实存在或是否有权访问。
- live下真实GetRuntimeData底层封装已保留，但公开Agent入口因Payload映射未确认而明确报RUNTIME_AGENT_SCHEMA_NOT_CONFIGURED。不是静默模拟或假装真实查询已完成。

## 已支持的新业务

- AgentManager：listAgents(ctx,{runtimeId})、listAgentModels(ctx,{runtimeId})。SDK模型字段见13号文档，不是服务端Payload定义。
- ConversationManager：createConversation、listConversations、getConversation、getConversationConfig、updateConversation、archiveConversation、unarchiveConversation；入参返回沿用13号文档。
- 文本消息：sendMessage、listMessages、getMessageDetail、subscribeConversation、sendMessageStream、cancelTurn；测试模型及待确认项见13号文档第9节。sendMessageStream已纠正为同步StreamHandle：await accepted取得受理，for await消费，await result取得权威Turn终态；cancel调用取消业务，iterator break只解绑，不接受旧listener参数。
- 业务模拟依赖按Client实例保存内存状态。创建同键同参幂等，异参冲突；配置修改可读回，归档可筛选；close清空状态。立即active及默认ask只是模拟约定。
- 初始config仍拒绝；测试时先创建再修改，不代表生产配置首轮生效时序已确定。

## 尚未实现

listRuntime、真实Payload映射/V2消息生产装配、图片/文件/附件及单次工具审批答复。消息六接口当前仅businessDataMode=mock可调试；live无适配器时失败。没有新增Conversation删除/关闭/清理方法。

完整示例：examples/nodejs-business.mjs。从环境变量提供WUYING_AUTH_CODE、WUYING_RUNTIME_ID、可选WUYING_CLIENT_ID；请勿把真实凭据写入文件或日志。执行示例会进行真实身份请求，不会创建真实会话。
