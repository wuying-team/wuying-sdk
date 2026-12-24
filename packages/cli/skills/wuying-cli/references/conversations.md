# 会话操作

以下命令使用已授权 user profile；自定义数据目录时给每条命令带相同 `--data-dir`。`RUNTIME_ID`、`AGENT_ID`、`CONVERSATION_ID`、`TURN_ID`、`MESSAGE_ID` 均来自实际返回。`CREATE_REQUEST_ID`、`COMMAND_ID` 由调用方为一次业务意图生成并保存，例如 UUID，不要把示例占位值用于所有任务。

## 发现、创建和续聊

```sh
wuying --profile user runtimes list --limit 50
wuying --profile user agents list --runtime RUNTIME_ID --limit 50
wuying --profile user models list --runtime RUNTIME_ID --agent AGENT_ID
wuying --profile user conversations list --runtime RUNTIME_ID --limit 50
wuying --profile user conversations get --runtime RUNTIME_ID \
  --conversation CONVERSATION_ID --consistency refresh
```

目录多页时按 `data.nextCursor` 继续，保持相同查询条件和 limit，直到 null；游标不解析、不拼接。Conversation get 默认 cache，显式 refresh 用于核实当前快照。读取同步覆盖信息，不能把过时/部分结果当完整目录。

用户明确要新会话时：

```sh
wuying --profile user conversations create --runtime RUNTIME_ID --agent AGENT_ID \
  --name "本次任务" --mutation-id CREATE_REQUEST_ID
```

当前 create 是单聊 `mode:single`；没有命令行建群、成员配置、派生或模型切换选项。`models list` 是发现能力，不表示 `run --model` 存在。保存返回的 conversationId 和 mutationId；重试同一个创建意图保持 Runtime、Agent、名称、mutationId 不变。响应丢失先读列表核对，无法确定时保留未知结果，不换 ID 连建。

续聊直接在原 Runtime/Conversation 再次 `run`，使用新的 command ID。不要每一轮重建会话。用户切换主题且明确要求独立上下文时才新建。

## 发送与流式观察

将自然语言任务写入本地 UTF-8 `task.txt`，再执行：

```sh
wuying --profile user --timeout 120000 --no-input --output jsonl run \
  --runtime RUNTIME_ID --conversation CONVERSATION_ID \
  --input-file ./task.txt --client-command-id COMMAND_ID
```

也可使用 `--text "非敏感短任务"` 或 `--stdin`（从保密管道读），三种文本输入恰选一种；最多 1 MiB、不能为空。不要把任务当本机 shell 执行。

附件用可重复的 `--attach ./本地文件`，最多 16 个普通文件，每个 1 字节至 10 MiB。CLI 上传再引用；本地路径不能当成云电脑上的路径。附件或正文变化代表不同请求，不能复用旧 ID。

`run` 默认等权威 Turn 终态。`--no-wait` 返回持久受理回执，适合外层调用时间有限的 Agent：

```sh
wuying --profile user --no-input run --runtime RUNTIME_ID \
  --conversation CONVERSATION_ID --input-file ./task.txt \
  --client-command-id COMMAND_ID --no-wait
```

受理示例结构：

```json
{"schemaVersion":1,"status":"accepted","outcome":"accepted","data":{"runtimeId":"RUNTIME_ID","conversationId":"CONVERSATION_ID","turnId":"TURN_ID","messageId":"MESSAGE_ID","clientMessageId":"CLIENT_MESSAGE_ID"}}
```

保存运行目标、profile/数据目录、command ID 与返回 ID。JSONL 每行独立解析，`status:event` 是过程，最后结果/错误才是命令结论；流消息为按 messageId 替换的快照，不能把每个快照当 token 追加。

## 等待终态与拿到回答

```sh
wuying --profile user turns status --runtime RUNTIME_ID \
  --conversation CONVERSATION_ID --turn TURN_ID
wuying --profile user --timeout 120000 turns wait --runtime RUNTIME_ID \
  --conversation CONVERSATION_ID --turn TURN_ID
wuying --profile user messages list --runtime RUNTIME_ID \
  --conversation CONVERSATION_ID --limit 50
wuying --profile user messages get --runtime RUNTIME_ID \
  --conversation CONVERSATION_ID --message MESSAGE_ID
```

`turns status` 的 `status:succeeded` 是查询成功，要看 `data` 中实际 Turn 状态。`run` / `turns wait` 的 `status:completed` 才证明执行完成；读取 `data.answers` 中返回的 Agent answer blocks，`data.resultCoverage` 另行证明回答同步覆盖。

`resultCoverage:partial` 时，从 `data.turn.messageIds` / `data.unavailable` 取得真实消息 ID，逐个 `messages get` 刷新 presentation；需要过程分页时使用该命令的 `--limit` / `--cursor`。不从工具输出、推理文字或空占位拼造最终回答；仍不完整就明确告诉用户缺口并保留原 Turn 查询方式。

运行中消息聚合上限 1024 条/4 MiB。恢复 wait 使用最近 100 条消息投影；长任务最终以明确 messageId 的 presentation 和历史补读，不能宣称恢复输出涵盖全部过程。

## 超时、重启、断线后恢复

按以下证据决定下一步，不自动重发：

| 已知事实 | 操作 |
|---|---|
| 已取得 turnId，任务未终结或本地等待退出 | 使用原 ID `turns status` / `turns wait` |
| 已 completed、回答覆盖不足 | `messages get` 刷新相应 messageId |
| 同一登录主体、同 profile、同 command ID 已有受理回执 | 同 ID、同输入的 run 会恢复等待而不再次发送；优先显式查原 Turn |
| 只有本地 intent，没有受理回执，报 `OUTCOME_UNKNOWN` | 读原会话消息核对；不删除回执、不换 ID 重发 |
| 同 ID 输入不同，报 `CONFLICT` | 核对原任务；仅用户要新任务时用新 ID |
| 重新登录造成 credential session 改变 | 原本地回执分区可能不同，按已保存的原 Turn ID 查询，不 replay run |
| 新安装/profile 返回 `SYNC_NOT_READY` | 尝试原 profile/目录或独立 history；缺少历史锚点不代表远端没执行 |

`--timeout` 为毫秒，1000..3600000；普通 SDK 调用最长 120000，延长 CLI 等待不保证每次网络调用也延长。避免紧密轮询，优先 `turns wait`。到本次任务约定的等待上界后报告当前状态和恢复命令；没有新的明确业务意图，不再发送。

## 历史读取与归档

```sh
wuying --profile user conversations history --runtime RUNTIME_ID \
  --conversation CONVERSATION_ID --all
```

独立 history 基于获权 IM 历史，返回原 `binding`、`projection`、`nextCursor`；Runtime 是 read hint，应检查返回 binding 的实际目标。历史可读不证明可写，也不会修复本地执行锚点。`messages list` 是会话消息投影，两者用途不同。

history 显示游标只属于原 SDK Client 生命周期；下一次 CLI 进程不能恢复该内存快照，即使同 profile 也可能 `CURSOR_EXPIRED`。优先在单个命令用 `--all` 完成有界翻页；最多 128 页、1024 条、4 MiB，不与 `--cursor` 合用。预算、连续性或权限失败不会返回部分成功；大历史超限时报告此 CLI 边界，不能跨进程拼造游标或改称完整读取。

用户要求归档时：

```sh
wuying --profile user conversations archive --runtime RUNTIME_ID \
  --conversation CONVERSATION_ID
wuying --profile user conversations get --runtime RUNTIME_ID \
  --conversation CONVERSATION_ID --consistency refresh
```

archive 只调用一次，无 mutation-id 参数。响应是归档 ACK，不等于任务停止或桌面资源释放；结果未知时只读核对，不自动重复 archive。CLI 没有 conversations delete/unarchive 命令。

## 审批和问答

`INTERACTION_REQUIRED`（exit 4）不是失败完成。先保留原 Turn，读取待办：

```sh
wuying --profile user interactions list --runtime RUNTIME_ID \
  --conversation CONVERSATION_ID
wuying --profile user interactions refresh --runtime RUNTIME_ID \
  --conversation CONVERSATION_ID
```

核对 interaction 的种类、turnId、请求内容、真实选项/问题及 writeVersion。refresh 的卡片在 `data.interactions`；`DETAIL_NOT_SYNCHRONIZED`、缺少 writeVersion 时继续恢复/告知缺口，不猜版本。`recovered:0` 不表示已处理。

权限请求：使用用户已明确授权的真实 optionId；缺少决定时展示选项含义并等用户选择。

```sh
wuying --profile user interactions respond --runtime RUNTIME_ID \
  --conversation CONVERSATION_ID --interaction INTERACTION_ID \
  --expected-version WRITE_VERSION --option OPTION_ID
```

问答请求：将真实题目 ID 和选择/文本写入本地 `answer.json`，例如：

```json
{"answers":[{"questionId":"QUESTION_ID","optionIds":["OPTION_ID"],"text":"补充回答"}]}
```

按题型填实际支持字段；仅支持跳过时可用 `{"skip":true}`。然后：

```sh
wuying --profile user interactions respond --runtime RUNTIME_ID \
  --conversation CONVERSATION_ID --interaction INTERACTION_ID \
  --expected-version WRITE_VERSION --answer-file ./answer.json
```

`--option` / `--answer-file` 恰选一种，回答 JSON 至多 64 KiB。respond 在自身 Client 内恢复临时上下文，仍校验传入的 expectedVersion。版本冲突/已过期先读回，不自动换版本重复批准；`pending` 只说明待同步，不循环重复提交。处理后用原 Turn 的 `turns wait` 接续，不新发 run。

## 停止任务

只有用户要求停止远端执行时：

```sh
wuying --profile user turns cancel --runtime RUNTIME_ID \
  --conversation CONVERSATION_ID --turn TURN_ID
wuying --profile user turns status --runtime RUNTIME_ID \
  --conversation CONVERSATION_ID --turn TURN_ID
```

`cancel_requested` 只说明受理取消，再用 status/wait 确认原 Turn 实际终态。已完成不能报告为已取消。远端 cancelled/interrupted 返回 exit 130；本地 Ctrl+C 也可能 exit 130，要结合 error.outcome 与 Turn 查询区分。不要用归档、登出、关 ASP 或结束本地进程代替任务取消。
