---
schema: 1
packages:
  js-sdk: none
  cli: none
category: changed
breaking: false
---

首次公开前将 Node SDK 与 CLI 的公共 scope 统一为 @wuying-team，并同步本地依赖、构建与消费者引用。SDK 使用 @wuying-team/wuying-sdk@1.0.0，CLI 使用 @wuying-team/wuying-cli@0.1.0，命令仍为 wuying；不改变运行接口、协议或依赖版本。本次沿用尚未公开的首版基线，不机械升级版本。

首发计划在公共 npm 发布 @wuying-team/wuying-sdk@1.0.0，并在 GitHub Release 提供同一公共 Node 安装包、来源清单和 SHA-256；内网 anpm 派生 @ali/wuying-sdk@1.0.0，master 成功准入提交的稳定预览版本使用 next，正式版人工批准至 latest。两种包名有各自安装及 import 路径，不作为同名依赖互换；CLI、Java、Go 不发包。当前仅发布准备，anpm 非交互认证未核实，真实写入默认关闭。公共 npm 仅人工发布，不随 main 提交自动发包。

新增一次性人工文档仓迁移入口，保留公开历史但替换当前文件树，仅创建一个经准入的源码快照和待评审 PR。默认仅预演，公开许可及文档站点切换未确认时不能写入，不强推、不自动合并或发布。这些发布流程改动不改变 SDK 运行行为。

本片段同时涉及尚未发布的 CLI，Node 首版纳入相关内容后仍保留片段；后续发布准备需按 includedUnits 识别已纳入部分，不能再次将其当作 Node 版本升级输入。
