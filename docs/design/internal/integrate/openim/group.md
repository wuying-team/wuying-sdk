# OpenIM Group 模块文档

## 文件概述

**对应源文件**: `/Users/zhaowenqiang/AI/wuying-sdk/wuying-sdk-go/internal/integrate/openim/group.go`

`group.go` 提供了 OpenIM 群组相关的管理功能，包括：

- 获取用户已加入的群组列表
- 加入指定群组
- 获取指定群组的详细信息

所有操作通过 `Client` 类型的方法调用，内部使用 OpenIM SDK 的 `open_im_sdk` 包进行底层通信，并采用异步回调模式。

---

## 类型定义

### LocalGroup

```go
type LocalGroup struct {
    GroupID                string `json:"groupID"`
    GroupName              string `json:"groupName"`
    Notification           string `json:"notification"`
    Introduction           string `json:"introduction"`
    FaceURL                string `json:"faceURL"`
    OwnerUserID            string `json:"ownerUserID"`
    CreateTime             int64  `json:"createTime"`
    MemberCount            int32  `json:"memberCount"`
    Status                 int32  `json:"status"`
    CreatorUserID          string `json:"creatorUserID"`
    GroupType              int32  `json:"groupType"`
    NeedVerification       int32  `json:"needVerification"`
    LookMemberInfo         int32  `json:"lookMemberInfo"`
    ApplyMemberFriend      int32  `json:"applyMemberFriend"`
    NotificationUpdateTime int64  `json:"notificationUpdateTime"`
    NotificationUserID     string `json:"notificationUserID"`
    Ex                     string `json:"ex"`
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| GroupID | string | 群组唯一标识 |
| GroupName | string | 群组名称 |
| Notification | string | 群组公告内容 |
| Introduction | string | 群组简介 |
| FaceURL | string | 群组头像 URL |
| OwnerUserID | string | 群主用户 ID |
| CreateTime | int64 | 群组创建时间戳（毫秒） |
| MemberCount | int32 | 群组成员数量 |
| Status | int32 | 群组状态（0=正常，1=被封禁，2=已解散） |
| CreatorUserID | string | 群组创建者用户 ID |
| GroupType | int32 | 群组类型（0=普通群，1=工作群，2=超级群） |
| NeedVerification | int32 | 加群验证（0=不验证，1=需要验证） |
| LookMemberInfo | int32 | 查看成员信息权限 |
| ApplyMemberFriend | int32 | 申请添加成员为好友权限 |
| NotificationUpdateTime | int64 | 公告最后更新时间戳 |
| NotificationUserID | string | 最后更新公告的用户 ID |
| Ex | string | 扩展字段（JSON 字符串，可存储自定义业务数据） |

**说明**: `LocalGroup` 是从本地数据库获取的群组信息结构体。其中 `Ex` 字段是 JSON 字符串，可用于存储自定义扩展信息（如 `wuyingServerId`、`singleChat` 等业务字段）。

---

### joinedGroupsCallback

```go
type joinedGroupsCallback struct {
    err    error
    groups []*LocalGroup
    done   chan struct{}
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| err | error | 操作错误信息 |
| groups | []*LocalGroup | 返回的群组列表 |
| done | chan struct{} | 异步完成信号通道 |

**说明**: 用于处理获取已加入群组列表的异步回调。

---

### groupsCallback

```go
type groupsCallback struct {
    err    error
    groups []*LocalGroup
    done   chan struct{}
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| err | error | 操作错误信息 |
| groups | []*LocalGroup | 返回的群组列表 |
| done | chan struct{} | 异步完成信号通道 |

**说明**: 用于处理获取指定群组信息的异步回调。结构与 `joinedGroupsCallback` 相同，但用于不同的 API 调用。

---

## 方法说明

### GetJoinedGroupList()

```go
func (c *Client) GetJoinedGroupList(ctx context.Context) ([]*LocalGroup, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文，用于追踪和操作 ID |

**返回值**:

| 类型 | 说明 |
|------|------|
| []*LocalGroup | 用户已加入的群组列表 |
| error | 查询失败时返回错误；成功返回 nil |

**功能描述**: 获取当前用户已加入的所有群组列表。

**关键流程**:

1. 创建 `joinedGroupsCallback` 回调对象
2. 调用 `open_im_sdk.GetJoinedGroupList` 异步查询
3. 阻塞等待 `<-cb.done`
4. 检查回调错误，包装为 `model.SDKError`（使用 `ErrCodeIMInitFailed`）
5. 返回解析后的群组列表

---

### JoinGroup()

```go
func (c *Client) JoinGroup(ctx context.Context, groupID, reqMsg string) error
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文，用于追踪和操作 ID |
| groupID | string | 要加入的群组 ID |
| reqMsg | string | 加群申请消息（用于需要验证的群组） |

**返回值**:

| 类型 | 说明 |
|------|------|
| error | 加入失败时返回错误；成功返回 nil |

**功能描述**: 申请加入指定群组。如果群组需要验证（`NeedVerification != 0`），则需要群主或管理员审批。

**关键流程**:

1. 创建 `baseCallback` 回调对象（op="join_group"）
2. 调用 `open_im_sdk.JoinGroup`，传入参数：
   - groupID: 群组 ID
   - reqMsg: 申请消息
   - joinSource: 固定为 2（通过搜索加入）
   - ex: 空字符串（扩展字段）
3. 检查回调错误，包装为 `model.SDKError`
4. 返回结果

---

### GetSpecifiedGroupsInfo()

```go
func (c *Client) GetSpecifiedGroupsInfo(ctx context.Context, groupIDs []string) ([]*LocalGroup, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文，用于追踪和操作 ID |
| groupIDs | []string | 要查询的群组 ID 列表 |

**返回值**:

| 类型 | 说明 |
|------|------|
| []*LocalGroup | 指定群组的详细信息列表 |
| error | 查询失败时返回错误；成功返回 nil |

**功能描述**: 批量获取指定群组的详细信息。

**关键流程**:

1. 将 `groupIDs` 序列化为 JSON 数组字符串
2. 创建 `groupsCallback` 回调对象
3. 调用 `open_im_sdk.GetSpecifiedGroupsInfo` 异步查询
4. 阻塞等待 `<-cb.done`
5. 检查回调错误，包装为 `model.SDKError`
6. 返回解析后的群组列表

---

## 回调方法

### joinedGroupsCallback.OnError()

```go
func (c *joinedGroupsCallback) OnError(errCode int32, errMsg string)
```

**功能**: 设置错误信息并关闭 done 通道（带 nil 检查防止重复关闭）。

---

### joinedGroupsCallback.OnSuccess()

```go
func (c *joinedGroupsCallback) OnSuccess(data string)
```

**功能**: 将 JSON 字符串反序列化为 `[]*LocalGroup`，关闭 done 通道。解析失败时设置错误。

---

### groupsCallback.OnError() / OnSuccess()

与 `joinedGroupsCallback` 的实现完全相同，区别仅在于用于不同的 API 调用。

---

## 伪代码示例

### 获取已加入的群组列表

```
ctx = context.Background()

groups, err = client.GetJoinedGroupList(ctx)

if err != nil {
    print("获取群组列表失败:", err)
} else {
    for group in groups {
        print("群组:", group.GroupName, "ID:", group.GroupID)
        print("成员数:", group.MemberCount)
        print("群主:", group.OwnerUserID)
    }
}
```

### 加入群组

```
ctx = context.Background()
group_id = "group_789"
req_msg = "你好，我想加入这个群组"

err = client.JoinGroup(ctx, group_id, req_msg)

if err != nil {
    print("加群失败:", err)
} else {
    print("加群申请已提交")
    // 注意：如果需要验证，实际加入需要管理员审批
}
```

### 批量获取群组信息

```
ctx = context.Background()
group_ids = ["group_001", "group_002", "group_003"]

groups, err = client.GetSpecifiedGroupsInfo(ctx, group_ids)

if err != nil {
    print("获取群组信息失败:", err)
} else {
    for group in groups {
        print("群组:", group.GroupName)
        print("公告:", group.Notification)
        print("简介:", group.Introduction)
        
        // 解析扩展字段
        if group.Ex != "" {
            ext = json.Unmarshal(group.Ex)
            print("wuyingServerId:", ext.WuyingServerID)
            print("singleChat:", ext.SingleChat)
        }
    }
}
```

### 使用 Ex 扩展字段匹配特定群组

```
// 查找 singleChat=true 且 WuyingServerId 匹配的群组
target_server_id = "server_123"

groups = client.GetJoinedGroupList(ctx)

for group in groups {
    if group.Ex == "" {
        continue
    }
    ext = json.Unmarshal(group.Ex)
    if ext.WuyingServerID == target_server_id && ext.SingleChat == true {
        print("找到匹配的群组:", group.GroupID)
        return group
    }
}
```

---

## 注意事项

1. **异步转同步**: 所有方法内部都使用 `<-cb.done` 阻塞等待异步回调，对外表现为同步调用
2. **错误码复用**: 群组相关错误统一使用 `ErrCodeIMInitFailed`（虽然语义上不完全匹配，但保持了代码一致性）
3. **Ex 字段**: 扩展字段 `Ex` 是 JSON 字符串，需要手动反序列化。常用于存储业务相关的元数据
4. **加群方式**: `JoinGroup` 中的 `joinSource` 硬编码为 2（通过搜索加入），这是 OpenIM SDK 的约定值
5. **空值安全**: 回调方法中对 `done` 通道进行了 nil 检查，防止重复关闭导致 panic
6. **接口校验**: 通过 `var _ open_im_sdk_callback.Base = (*groupsCallback)(nil)` 在编译时确保接口实现正确
7. **群组类型**: `GroupType` 中 0=普通群，1=工作群，2=超级群；超级群支持更多成员和更丰富的功能
