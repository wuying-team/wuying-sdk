# 02 Conversation 与身份模型

> 来源：03 §3.7/§4、08 §2/§5、17 §4.2/§9/§16.5。以下为目标业务模型，不是旧 Session 的字段重命名。

## A. 概念与组织关系

```text
AgentCatalog（产品定义）
  └─ AgentInstance（桌面/Gateway 内可用实例）
      └─ Conversation（用户可见会话，UUID）
          ├─ Turn（一次执行轮次，runId 对应 turnId）
          │   └─ TurnItem（文本、工具、推理、错误等内容项）
          ├─ ConversationMessage（气泡/消息段投影，可能引用某 Turn 的一段 Items）
          ├─ EventJournal（按会话排序的事件日志）
          └─ 子 Conversation（parentId 等显式关联）

实时帧 ──按 runId/messageId/toolCallId 归组──► Turn 与内容项的实时视图
历史行 ──按身份和版本合并──────────────────► 同一业务视图
```

| 概念 | 是什么 | 不是什么 |
| --- | --- | --- |
| Conversation | 会话聚合根，持有 Agent 路由、标题、模型、Kind/Role、父子关系 | IM 群、Provider session 或一条消息 |
| Turn | 一次运行的生命周期/取消单位，active/completed/error/cancelled | 固定一问一答的两个气泡；一个 Turn 可有多个文本和工具项 |
| TurnItem | 六类内容投影：user_message、assistant_message、tool_call、reasoning、error、interjection | 每一个 delta 对应的一行 |
| Message | 对外查询 DTO，由投影解码形成；具体内容结构按新 schema | 必然存在的同名数据库表、完整原始事件日志 |
| ConversationMessage | 气泡或折叠段，含 sourceConversationId、turnId、Item 范围、摘要、执行状态 | 必然与 Turn 一对一；同 Turn 可有 folded 段和后续段 |
| 帧 | 文本增量、工具事件、快照、生命周期等事件 | 一律等同 Message；END 也不等于整个 Turn 结束 |

主列表是否包含 child/group、允许修改哪些关系，按 Gateway 过滤契约，不从名称或 ID 前缀推断。17 与 08 的 Role/Status 枚举存在版本差异，实施前冻结样本；未知值走显式兜底，不擅自改成 idle。

## B. 身份模型：至少分清三层

| 层 | 标识 | 维护方与使用边界 |
| --- | --- | --- |
| 业务会话 | Gateway conversationId，公共 DTO 中 `Conversation.id` | 调用方 SDK 缺省生成 UUID v4，Gateway 校验；所有新 API 使用它 |
| IM 承载 | groupID、sg 形式 conversationID、gatewayGroupID 等 | IM/Gateway 绑定接口维护；SDK 只消费确认过的映射 |
| Provider 运行时 | `agent_session.session_id` | 执行侧私有；重建后可变化，不暴露给客户 |

17 §16 的 `carrierSessionId` 示例混用了 IM 承载会话与 Provider session。实现时拆开内部含义，不把两者写进一个未经定义的字段。默认不公开 carrier 字段。

现有创建 HTTP 返回 `conversationID=sg_<gid>`、`groupID`、`gatewayGroupID`。**不能仅因后者也是 UUID 就断定它等于目标业务 Conversation.id**：它可能代表 Gateway 群根，而目标会话可能是关联子会话。需服务端给出绑定关系与样本。

### B1. ID 开发规则

1. 新 create 缺省 conversationId 时生成一次 UUID v4；失败重试复用，不重复生成。
2. 用户 messageId 同理；Gateway 产生的 turnId、助手 messageId、toolCallId、attachmentId 原样透传。
3. 03 的“未来带前缀 ID”不是当前对外创建规则；优先遵守其 §3.7 与 17 的 UUID v4 校验。
4. 旧历史 ID 保持原样，不去横线、不改大小写、不删 `sg_` 后当 Gateway ID。
5. 公共写入校验与存量读取兼容分开：读到 `acp:` 等内部子会话引用，不代表允许客户以该值调用所有外部命令。
6. 映射丢失或版本不匹配时显式失败/回源查询，不返回另一空间 ID 冒充成功。

## C. 七项会话接口的实施设计

统一入口：`agentMgr.conversations`。表内方法、命令是 17 号目标；W3 读仍需缓存完整性与回源策略。

| 方法 | 承载/命令 | SDK 具体逻辑 | 缓存与兼容 |
| --- | --- | --- | --- |
| create | W1 → `gateway.newSession` | 解析 Agent 路由；校验/生成 ID；传 agentId/directory/model/subAgentId；解码 ConversationResult | 远端成功后合并响应；不等待 OpenIM 群列表轮询 |
| get | W3；回源 W5 `gateway.getSession` | 按业务 UUID 查询 Conversation 与 turns；返回 state/sessionConfig 等已定义字段 | 本地缺行/缺附属字段不是远端 not_found；需回源补齐 |
| list | W3；回源 W5 `gateway.listSessions` | 按 directory/agentId/分页过滤与排序；组装 conversations、total | 缓存仅一页时不能把其长度当服务端 total |
| update | W5 `gateway.updateSession` | 仅支持文档 patch name/model/pinned；校验可更新字段 | 不把 name 映射成未确认的 IM name；archive 非新一期公开字段 |
| delete | W5 `gateway.deleteSession` | 解释删除/已删除；成功后清理相关投影和订阅上下文 | IM dismiss 不自动等价删除 Gateway 会话；已授权且明确不存在才归一成功 |
| enter | W5 `gateway.enterSession` | 激活/恢复会话运行上下文，解释 ack | 不等于 events.subscribe；enter 本身不自动替客户注册监听 |
| close | W5 `gateway.closeSession` | 释放运行会话；可能隐式取消活跃 Turn；保留历史 | 不等于 delete 或 Client.close；禁止凭空新增 Conversation.status=closed |

### C1. 创建幂等不能按目录误合并

03 §3.7 明确“同 ID + 同 agentId/directory 命中”，17 的部分 Mock 描述却写“同 agentId/directory 就复用”。两者不等价。

本方案暂按前者建测试：同 UUID 同归属返回既有会话；同 UUID 跨归属冲突；已删除 UUID 不能复用；不同 UUID 同 Agent/目录的多会话不在 SDK 自行合并。最终以真实 Gateway 契约确认，不能让简化 Mock 改变业务含义。

### C2. 写后读取

- 命令成功响应先合并到内存态，后台补齐服务端快照；缓存写失败不撤销已经成功的远端业务。
- 若响应仅 ack，不凭本地输入伪造全部 Conversation 字段；标记需刷新并查询权威快照。
- 较旧 sync 响应不得覆盖刚确认的新版本。服务端无版本时，无法证明完整顺序，需联调补契约。

## D. 现有分层如何调整

| 任务 | 修改点（后续） | 不动范围 |
| --- | --- | --- |
| CV-01 新模型 | 重做 `model/conversation.ts`：业务 UUID、Kind/Role/状态、结果模型；承载字段下沉内部 | 旧 `model/session.ts` 保留 TODO |
| CV-02 新契约 | 扩展 `interfaces/conversation.ts` 到七方法、明确 context 与 DTO | 不将旧 SessionOperations 原地改语义 |
| CV-03 业务服务 | ConversationService 增路由解析、输入校验、幂等结果解释、读回源 | 不复制底层连接/同步状态机 |
| CV-04 绑定 | 当前 Routes 由四个 IM HTTP 方法改为 SPI/Gateway 命令绑定 | 不假设必须新增“Proxy”目录 |
| CV-05 门面 | 挂 AgentManager.conversations，调整前序未发布顶层入口及测试 | 保留旧 Session/SingleAgentManager 文件与旧入口行为 |
| CV-06 迁移说明 | 逐项列旧 create/list/delete 与新方法的语义差别 | 不宣称旧 Session 数据可无损直接转换 |

TODO 建议表达：`TODO(conversation-migration): 保留旧 Session 链路供迁移；新业务使用 Conversation，待调用方迁移完成后评估移除。` 不含人名。

## E. 验收用例与阻塞项

验收必须覆盖：

- 七项方法正常路径；非法 UUID；跨桌面/跨用户；缺映射；空列表；缓存只覆盖部分分页。
- 重复 create、跨归属冲突、删除后重建冲突；update 的字段白名单与显式 false 值。
- close 后历史仍可查；close 与 Client.disconnect 互不混用；delete 后迟到事件不复活会话。
- 本地新骨架迁移后公共 DTO 不泄漏 IM/Provider 身份；旧 Session 测试与非 IM 测试不回退。

P0 依赖：Gateway/IM 双 ID 映射；get/list 完整返回形状；update/enter/close 响应；create 幂等口径；真实 Relay 可达。关闭前可以完成门面和契约测试，不宣称端到端完成。
