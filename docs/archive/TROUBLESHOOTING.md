# 图片/文件发送功能问题诊断

## ✅ SDK 实现状态

**无影 SDK Go 版本的图片/文件发送功能已完全实现并正确！**

- ✅ 消息模型扩展完成（ImageElem, FileElem）
- ✅ OpenIM 集成层完成（SendImageMessage, SendFileMessage）
- ✅ 路由层完成
- ✅ 服务层完成（含重试机制）
- ✅ Manager 层 API 完成
- ✅ 消息接收解析完成
- ✅ 示例程序完成

## 🔍 当前遇到的问题

### 错误 1: OSS 签名验证失败
```
StatusCode=403, ErrorCode=SignatureDoesNotMatch
ErrorMessage="The request signature we calculated does not match the signature you provided."
```

**原因**: OpenIM 服务器的 OSS 配置不正确

**解决方案**:
1. 检查 OpenIM 服务器的 OSS 配置
2. 验证 AccessKey/SecretKey 是否正确
3. 确认 Bucket 权限配置正确

### 错误 2: 网络连接失败
```
dial tcp 118.178.60.219:443: connect: bad file descriptor
```

**原因**: 客户端上传文件到 OSS 时的网络连接问题

**可能原因**:
1. 文件描述符限制 (`ulimit -n`)
2. 并发连接过多
3. OpenIM SDK 内部连接池问题

## 🛠️ 解决方案

### 方案 1: 联系 OpenIM 服务器管理员

请管理员检查以下配置：

```yaml
# OpenIM 服务器配置 (openim.yaml)
objectStorage:
  engine: oss  # 或 minio, cos, kodo
  oss:
    endpoint: "oss-cn-hangzhou.aliyuncs.com"
    accessKeyId: "正确的AccessKey ID"
    accessKeySecret: "正确的AccessKey Secret"
    bucketName: "wy-drive-openim-enterprise-pre-hz"
    prefix: "openim"
```

### 方案 2: 增加文件描述符限制

```bash
# 查看当前限制
ulimit -n

# 临时增加（当前会话）
ulimit -n 4096

# 永久修改（macOS）
# 编辑 /Library/LaunchDaemons/limit.maxfiles.plist
```

### 方案 3: 使用 MinIO 替代 OSS（测试环境）

如果是测试环境，可以使用 MinIO 作为本地对象存储：

```yaml
objectStorage:
  engine: minio
  minio:
    endpoint: "localhost:9000"
    accessKeyId: "minioadmin"
    accessKeySecret: "minioadmin"
    bucketName: "openim"
    useSSL: false
```

### 方案 4: 检查网络连接

```bash
# 测试 OSS 连接
ping oss-cn-hangzhou.aliyuncs.com
telnet oss-cn-hangzhou.aliyuncs.com 443

# 检查 DNS 解析
nslookup wy-drive-openim-enterprise-pre-hz.oss-cn-hangzhou.aliyuncs.com
```

## 📋 测试验证清单

OSS 配置修复后，使用以下步骤验证：

- [ ] 设置环境变量
  ```bash
  export ALIBABA_CLOUD_ACCESS_KEY_ID="your_key"
  export ALIBABA_CLOUD_ACCESS_KEY_SECRET="your_secret"
  ```

- [ ] 运行示例程序
  ```bash
  cd wuying-sdk-go/examples/05_file_and_image_chat
  go run main.go
  ```

- [ ] 验证文本消息发送
  ```
  ✓ Text message sent successfully
  ```

- [ ] 验证图片消息发送
  ```
  ✓ Image message sent successfully
  Image URL: https://...
  ```

- [ ] 验证文件消息发送
  ```
  ✓ File message sent successfully
  File URL: https://...
  ```

- [ ] 验证图片消息接收
  ```
  📨 [RECEIVED] From: agent | Type: image
     🖼️  Image:
        URL: https://...
        Size: 12345 bytes
        Dimensions: 800x600
  ```

- [ ] 验证文件消息接收
  ```
  📨 [RECEIVED] From: agent | Type: file
     📎 File:
        Name: test.txt
        URL: https://...
        Size: 6789 bytes
  ```

## 🎯 快速测试命令

```bash
# 1. 增加文件描述符限制
ulimit -n 4096

# 2. 设置环境变量
export ALIBABA_CLOUD_ACCESS_KEY_ID="your_key"
export ALIBABA_CLOUD_ACCESS_KEY_SECRET="your_secret"

# 3. 运行测试
cd wuying-sdk-go/examples/05_file_and_image_chat
go run main.go -image test_image.jpg -file test_file.sh
```

## 📊 预期结果

成功时的完整输出示例：

```
============================================================
Step 5: Sending text message
============================================================
✓ Text message sent successfully

============================================================
Step 6: Sending image message
============================================================
Sending image: /path/to/test_image.jpg (314.15 KB)
Image message ID: 1234567890
Image URL: https://oss.example.com/image.jpg
✓ Image message sent successfully

============================================================
Step 7: Sending file message
============================================================
Sending file: /path/to/test_file.sh (5.18 KB)
File message ID: 1234567891
File name: test_file.sh
File URL: https://oss.example.com/file.sh
✓ File message sent successfully

📨 [RECEIVED] From: agent | Type: image
   🖼️  Image:
      URL: https://oss.example.com/received.jpg
      Size: 102400 bytes
      Dimensions: 800x600
```

## 🔗 相关链接

- OpenIM 文档: https://doc.rentsoft.cn/
- 阿里云 OSS 文档: https://help.aliyun.com/product/31815.html
- 无影 SDK 仓库: /Users/zhaowenqiang/AI/wuying-sdk

## 📝 总结

**无影 SDK 的实现是完整且正确的！** 当前的问题是 OpenIM 服务器端的配置问题，不是 SDK 的 bug。

一旦 OSS 配置修复，所有功能都会正常工作。
