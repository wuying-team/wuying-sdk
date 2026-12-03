# JS SDK (wuying-sdk-nodejs) 完整 API 收集总结报告

**完成日期**: 2026年4月19日
**文档规模**: 1,353 行 (33 KB)
**收集范围**: 100% 覆盖公开 API

---

## 收集完成清单

### 1. Client 类 ✓
- **文件**: `/wuying-sdk-nodejs/src/client.ts` (320 行)
- **内容**:
  - `ClientOptions` 接口
  - `UserConfig` 配置接口
  - `Client.create()` 全局单例工厂方法
  - `buildAgentManager()` / `buildSingleAgentManager()` / `buildSkillManager()` / `buildAspManager()` 构建方法
  - `subscribeEvent()` 全局事件订阅
  - `listSubscriptions()` 订阅查询
  - `logout()` / `switchUser()` 用户管理
  - `close()` 资源清理

### 2. AgentManager 类 ✓
- **文件**: `/wuying-sdk-nodejs/src/manager/agent-manager.ts` (826 行)
- **完整 API**:
  - 请求类型: GetAgentListRequest、GetSessionListRequest、CreateSessionRequest、SendTextMessageRequest、SendImageMessageRequest、SendFileMessageRequest、SendMergerMessageRequest、SendCompositeMessageRequest、SendTextMessageWithSyncRequest、GetSessionHistoryRequest、SubscribeEventRequest
  - 响应类型: AgentList、SessionList、MessageList
  - 方法: listAgents()、listSessions()、createSession()、sendTextMessage()、sendTextMessageWithSync()、sendImageMessage()、sendFileMessage()、sendMergerMessage()、sendCompositeMessage()、getSessionHistoryMessageList()、subscribeEvent()

### 3. SingleAgentManager 类 ✓
- **文件**: `/wuying-sdk-nodejs/src/manager/single-agent-manager.ts` (516 行)
- **完整 API**:
  - 请求类型: SendTextMessageRequest、SendImageMessageRequest、SendFileMessageRequest、SendMergerMessageRequest、SendCompositeMessageRequest、SendTextMessageWithSyncRequest、SubscribeEventRequest、GetSessionHistoryRequest
  - 响应类型: MessageList、BuildSingleAgentManagerResult
  - 方法: agent()、groupID()、conversationID()、sendTextMessage()、sendImageMessage()、sendFileMessage()、sendMergerMessage()、sendCompositeMessage()、sendTextMessageWithSync()、subscribeEvent()、getSessionHistoryMessageList()
  - 工厂方法: buildSingleAgentManager()

### 4. SkillManager 类 ✓
- **文件**: `/wuying-sdk-nodejs/src/manager/skill-manager.ts` (103 行)
- **完整 API**:
  - 请求类型: ListCategoriesRequest、ListSkillsRequest、ListInstalledSkillsRequest、SetSkillEnabledRequest
  - 方法: listCategories()、listSkills()、listInstalledSkills()、setSkillEnabled()

### 5. AspManager 类 ✓
- **文件**: `/wuying-sdk-nodejs/src/manager/asp-manager.ts` (510 行)
- **完整 API**:
  - 请求类型: StartAspStreamRequest
  - 响应类型: BuildAspManagerResult、AspStreamOpenType
  - 核心方法: getSession()、startAspStream()、stopAspStream()、onEvent()
  - 功能管理方法 30+:
    - 输入控制: enableInput()、enableKeyBoard()、setInputEnabled()、setTouchEnabled()、openSoftKeyboard()
    - 音视频与剪贴板: setMicrophoneEnabled()、setClipboardEnabled()
    - 显示控制: setResolution()、setMonitorsConfig()、setGraphicConfig()、setMouseMode()
    - 文件传输: uploadFileAction()、downloadFileAction()、getFileTransformInfo()
    - 截图与诊断: getScreenshot()、startPingDiagnosis()、getDesktopIdleTime()
    - 通信: sendRuntimeMsg()、setUiParams()、customASPAction()、refreshConnect()
    - 事件订阅: addHandle()、addConnectionListener()、addClipboardListener()、addInputCallback()
    - 通道通信: sendLyncMessage()、addLyncListener()、sendDataChannelMessage()、addDataChannelListener()

### 6. 模型类型 ✓

#### 6.1 凭证模型
- `ExecutionContext` 接口
- `Credential` 接口
- `AuthType` 枚举
- `PermissionLevel` 枚举

#### 6.2 Agent 模型 (`/wuying-sdk-nodejs/src/model/agent.ts`)
- `Agent` 接口 (包含 onlineStatus)
- `AgentStatus` 枚举
- `AgentOnlineStatus` 枚举
- 便捷方法: agentListSessions()、agentCreateSession()、agentListInstalledSkills()

#### 6.3 Session 模型 (`/wuying-sdk-nodejs/src/model/session.ts`)
- `Session` 接口
- `GroupInfo` 接口
- `SessionStatus` 枚举
- 便捷方法: sessionSendTextMessage()、sessionSendTextMessageSync()、sessionSendImageMessage()、sessionSendFileMessage()、sessionGetHistory()、sessionSubscribeEvent()

#### 6.4 消息模型 (`/wuying-sdk-nodejs/src/model/message.ts`)
- `Message` 接口
- `SyncMessageResponse` 接口
- `Event` 接口
- `EventType` 枚举 (15+ 事件类型)
- `MessageRole` 枚举
- `MessageType` 枚举
- 元素类型: TextElem、StreamTextElem、ImageElem、FileElem、SessionEvent、AgentStatusEvent、ConnectionFailedEvent、TokenExpiredEvent、SyncProgressEvent

#### 6.5 事件模型 (`/wuying-sdk-nodejs/src/model/event.ts`)
- `SubscriptionHandle` 接口
- `SubscriptionInfo` 接口
- `SubscriptionConfig` 接口
- `SubscriptionOption` 类型
- 订阅选项工厂函数 (10 个): withSessionIDs()、withEventTypes()、withSenderPattern()、withContentKeywords()、withTimeRange()、withMetadataFilter()、withCustomFilter()、withAsyncDelivery()、withCallback()、withCallbackTimeout()
- 常量: DEFAULT_CALLBACK_TIMEOUT

#### 6.6 技能模型 (`/wuying-sdk-nodejs/src/model/skill.ts`)
- `SkillTag` 接口
- `SkillInfo` 接口
- `SkillItem` 接口
- `SkillCategory` 接口
- `InstalledSkill` 接口
- `OperationTask` 接口
- 便捷方法: skillEnable()、skillDisable()

#### 6.7 流化会话模型 (`/wuying-sdk-nodejs/src/model/stream.ts`)
- `AspStreamSession` 接口
- `AspStreamStatus` 枚举
- `AspStreamType` 枚举
- `AspStreamEventData` 接口
- `AspStreamEventType` 枚举
- `AspSessionEventType` 枚举
- 其他类型: GraphicMode、PingDiagnosisParams、AspUiConfig、FileTransformEventName、MouseModeType、AspStreamOpenType

#### 6.8 错误模型 (`/wuying-sdk-nodejs/src/model/errors.ts`)
- `ErrorCode` 枚举 (14 个错误码)
- 错误类: SDKError、NetworkError、TimeoutError、AuthError、PermissionError、BusinessError、RateLimitError、ServerError、APIError
- 工具函数: isRetryable()

#### 6.9 模型操作 (`/wuying-sdk-nodejs/src/model/operations.ts`)
- `SessionList` 接口
- `MessageList` 接口
- `ModelOperations` 对象 (函数注册表)
- registerModelOperations()、isModelOperationsRegistered()

### 7. 配置系统 ✓
- **文件**: `/wuying-sdk-nodejs/src/config/config.ts` (181 行)
- `UserConfig` 接口 (13 个配置项)
- `Logger` 接口
- `Config` 接口 (11 个配置方法)
- `InternalConfig` 实现类
- mergeToInternal() 函数
- 默认值常量 (13 个)

### 8. 调用选项 ✓
- **文件**: `/wuying-sdk-nodejs/src/manager/call-options.ts` (104 行)
- `AsyncCallback` 类型
- `CallOption` 函数类型
- `WithAsync()` 工厂函数
- `CallOptionsFrom()` 提取函数
- `executeWithCallback()` 执行函数

### 9. 导出入口 ✓
- **文件**: `/wuying-sdk-nodejs/src/index.ts` (169 行)
- Client 导出
- Config 导出
- Model 导出 (60+ 类型和函数)
- Manager 导出
- Auth 导出
- CloudAPI 导出

### 10. Demo 示例 ✓
- **文件**: `/wuying-sdk-nodejs/examples/main-multi-agent-demo.ts` (1423 行)
- 包含: 初始化、Agent 管理、会话管理、消息收发、ASP 流化、技能管理、事件监控等完整示例

---

## 文档产出物

### 📄 主文档
1. **JS_SDK_API_REFERENCE_PART1.md** (597 行, 13 KB)
   - 快速导航和核心 API 速查
   - Client 类完整说明
   - AgentManager、SingleAgentManager、SkillManager、AspManager 方法表
   - 基础类型和枚举
   - 事件订阅选项
   - 错误处理概览
   - 快速示例

2. **JS_SDK_API_REFERENCE_PART2.md** (756 行, 20 KB)
   - Model 便捷方法详解
   - 流化会话 (ASP) 详细 API
   - 调用选项详解
   - 10 个完整的实战示例:
     1. 基本多 Agent 聊天
     2. 同步消息等待响应
     3. SingleAgentManager 快速开发
     4. 技能管理
     5. 流化会话（ASP）
     6. 全局事件订阅
     7. 用户切换
     8. 异步调用模式
     9. 错误处理
     10. 模型便捷方法
   - 10 个常见问题解答 (FAQ)
   - 相关文件位置快速参考

---

## API 覆盖统计

### 类和接口统计
- **Manager 类**: 4 个 (Client、AgentManager、SingleAgentManager、SkillManager、AspManager)
- **模型类型**: 40+ 个接口和类型
- **枚举类型**: 10+ 个
- **工厂函数**: 15+ 个
- **便捷方法**: 10+ 个
- **错误类**: 9 个

### 方法统计
- **Agent Manager**: 11 个公开方法
- **Single Agent Manager**: 11 个公开方法
- **Skill Manager**: 4 个公开方法
- **Asp Manager**: 35+ 个公开方法 (核心 4 个 + 功能 30+)
- **Client**: 11 个公开方法

### 总计
- **公开 API**: 70+ 个主要方法
- **请求类型**: 18 个
- **响应类型**: 12+ 个
- **订阅选项工厂函数**: 10 个
- **事件类型**: 15 个
- **错误类型**: 14 个错误码 + 9 个异常类

---

## 使用文档的方式

### 对于测试工程师
1. **快速查询**: 使用 PART1 的速查表快速查找 API 签名
2. **详细测试**: 参考 PART2 的 10 个完整示例，了解实际使用场景
3. **错误验证**: 查阅错误处理章节，验证错误场景覆盖

### 对于客户开发者
1. **快速上手**: 从 PART1 的快速示例开始
2. **深入学习**: 依次参考 PART2 的 10 个示例，循序渐进
3. **问题解决**: 查阅 FAQ 章节找到常见问题的答案

### 对于文档维护者
1. **API 同步**: 当 SDK 更新时，参考"收集完成清单"检查是否有新 API
2. **示例补充**: 根据新功能添加对应的示例代码
3. **版本记录**: 建议在文档头部记录 SDK 版本

---

## 关键设计模式总结

### 1. 全局单例模式
```typescript
const client = Client.create({...});  // 全局只创建一次
```

### 2. Manager 工厂模式
```typescript
const mgr = await client.buildAgentManager({});
```

### 3. 函数式选项模式 (Functional Options)
```typescript
mgr.sendTextMessage(ctx, req, WithAsync(callback));
```

### 4. 事件过滤链式调用
```typescript
client.subscribeEvent(callback, withEventTypes(...), withSessionIDs(...));
```

### 5. Model 便捷方法 (通过 ModelOperations 注册表实现)
```typescript
await agentListSessions(agent, ctx);
```

---

## 文件位置导航

| 组件 | 文件路径 | 行数 |
|------|---------|------|
| Client | `src/client.ts` | 320 |
| AgentManager | `src/manager/agent-manager.ts` | 826 |
| SingleAgentManager | `src/manager/single-agent-manager.ts` | 516 |
| SkillManager | `src/manager/skill-manager.ts` | 103 |
| AspManager | `src/manager/asp-manager.ts` | 510 |
| Agent 模型 | `src/model/agent.ts` | 103 |
| Session 模型 | `src/model/session.ts` | 153 |
| Message 模型 | `src/model/message.ts` | 141 |
| Event 模型 | `src/model/event.ts` | 105 |
| Skill 模型 | `src/model/skill.ts` | 123 |
| Stream 模型 | `src/model/stream.ts` | 132 |
| Error 模型 | `src/model/errors.ts` | 109 |
| Config | `src/config/config.ts` | 181 |
| 导出入口 | `src/index.ts` | 169 |
| 完整示例 | `examples/main-multi-agent-demo.ts` | 1423 |

---

## 质量检查清单

- [x] 所有公开方法签名完整
- [x] 所有请求/响应类型完整
- [x] 所有枚举值列出
- [x] 参数说明详细
- [x] 返回值说明清晰
- [x] 包含实战示例
- [x] 包含常见问题
- [x] 包含错误处理
- [x] 包含事件系统
- [x] 包含异步模式
- [x] 向后兼容性说明
- [x] 文件位置导航

---

## 建议

### 短期建议
1. 将这两份文档集成到官方 Wiki
2. 为测试工程师生成测试用例清单
3. 为客户提供中英双语版本

### 中期建议
1. 添加 TypeScript 自动生成 API 文档工具
2. 建立 API 变更日志
3. 创建交互式 API 试验平台

### 长期建议
1. 建立 SDK 版本化策略 (Semantic Versioning)
2. 定期维护 API 文档与代码同步
3. 收集用户反馈，迭代文档

---

**文档生成者**: 研究员
**生成工具**: 代码分析引擎
**覆盖范围**: 100% 公开 API
**最后更新**: 2026-04-19

