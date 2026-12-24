# 其他 CLI 能力

仅在用户请求相应能力时执行；保持其指定身份、资源、地域和操作。先用实际安装版本的子命令 `--help` 核对是否支持。登录方式见 [setup](setup.md)。

## 云电脑资源

| 命令 | 用户身份 | 管理员 AKSK / OAuth |
|---|---|---|
| desktops create / wait、auth code | 不支持 | 支持，受 RAM 权限约束 |
| desktops start / stop / reboot / reset | 支持用户 1002 | 支持管理员 0930 |
| desktops delete | 不支持 | 支持 |

资源请求使用 SDK camelCase JSON，`--request-file` 或 `--stdin` 恰选一个，上限 64 KiB；只有 create 可以两者都省略，使用 SDK 默认项。示例请求需要替换真实目标：

```json
{"regionId":"cn-hangzhou","desktopIds":["DESKTOP_ID"]}
```

```sh
wuying --profile admin desktops start --request-file ./target.json
wuying --profile admin desktops stop --request-file ./target.json
wuying --profile admin desktops reboot --request-file ./target.json
wuying --profile admin desktops reset --request-file ./reset.json
wuying --profile admin desktops delete --request-file ./target.json
```

这些是不同用户意图的备选命令，不按代码块顺序批量执行。reset 可以初始化磁盘，应保持用户指定的 imageId/operateType/磁盘含义；用户模式必须给 imageId，管理员可省略。不自行补默认镜像或扩大 desktopIds。

创建可显式指定：

```json
{"regionId":"cn-hangzhou","officeSiteId":"OFFICE_SITE_ID","bundleId":"BUNDLE_ID","endUserIds":["END_USER_ID"]}
```

```sh
wuying --profile admin desktops create --request-file ./create.json > create-receipt.json
# 从该回执的真实 desktopIds 和原 regionId 构造 target.json 后：
wuying --profile admin desktops wait --request-file ./target.json
```

创建与等待分开能保留恢复坐标；create 也可 `--wait`，但超时可能缺少已受理坐标。order-only 结果可能还没有桌面 ID，不能为取得 ID 重新创建。无输入的 create 使用 SDK 默认配置，可能产生计费资源；仅用户允许默认配置时使用。

生命周期操作返回 accepted 不证明操作完成。wait 只验创建就绪，不证明重启、重置或释放结束。reset 的个别拒绝不会撤销其他桌面的受理，检查 error.details 完整逐项回执。写入不自动重试/拆批，未知结果先按保存坐标核对。

## 管理员远程脚本

`runtimes run-command` 当前支持管理员 0930（AKSK/OAuth）；用户 1002 返回 UNSUPPORTED，不自动提权。这与自然语言 `run` 不同。

Windows 示例 `command.json`：

```json
{"regionId":"cn-hangzhou","desktopIds":["DESKTOP_ID"],"type":"RunPowerShellScript","commandContent":"Write-Output hello"}
```

```sh
wuying --profile admin --output jsonl --timeout 600000 \
  runtimes run-command --request-file ./command.json
wuying --profile admin --output jsonl --timeout 600000 \
  runtimes subscribe-command --request-file ./observation.json
```

按目标 OS 选择实际支持的脚本类型。及时保存 accepted 事件的 invokeId；恢复用 `observation.json`：`{"regionId":"实际地域","desktopIds":["实际ID"],"invokeId":"原回执ID"}`。subscribe-command 只观察，不重新运行。JSONL 事件 type 为 runtime-command，输出是替换快照，检查截断标记与逐桌面状态/exitCode。所有目标成功才 completed；`RUNTIME_COMMAND_FAILED` / exit 5 的 details 有逐项结果。超时、Ctrl+C 不停止远程脚本；不要再次 run-command 代替恢复。

## 浏览器 ASP 桌面

```sh
wuying --profile user --output jsonl asp open --desktop DESKTOP_ID --region REGION_ID
```

需要用户身份和已存在、获权桌面；不必 Agent 目录或在线 doctor 预检。它启动浏览器交互桌面，不创建会话/发送任务。保持 CLI 前台运行；默认 1 小时，`--timeout` 可调整。首次浏览器交接 60 秒内领取，刷新不能复用。profile 锁会持续占用，不能在另一进程强占。

浏览器 Disconnect/关闭页、Ctrl+C 或本地到期只结束查看会话，不停止/释放云电脑，也不取消 Agent Turn。只有 ASP connected 状态证明连接，不以浏览器打开代替验收。CLI 不提供程序化截图/鼠标/键盘 API。

应用嵌入时才检查 `asp open --help` 中 `--viewer-fd 3` / `--embed-origin`。一次性交接 URL 只能走宿主私有 pipe，不进入聊天、日志或持久 UI 参数。
