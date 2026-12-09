# wuying-sdk 内网 CI Toolchain 与 Certification 稳定性改造方案

> 状态：方案二（Registry-only）已完成候选构建和双执行池验收，正在切换正式 CI；方案一（私有不可变 OSS）保留为未来升级
>
> 激活分支：`feat/ci-toolchain-activate-registry-only`
>
> 基线：内网 `origin/master` 提交 `8cd4a1651fef047a3a3bf433cff982df312bc0dd`
>
> 盘点日期：2026-12-09

## 1. 摘要

CI/CD v2 已把开发检查、`master` Certification、GitHub 晋级和正式发布拆成不同信任阶段，但当前构建环境仍允许部分工具在任务运行时直接从外网下载。2026-12-09 的首次 `master` Certification 真实运行表明：同一提交、同一容器镜像和同一资源规格，在不同 Aone 执行宿主上会因外网可达性不同得到不同结果。

本方案把该问题从“为 Mintlify 增加重试”提升为通用的内网 CI Toolchain 治理：

- 稳定的编译器、CLI、扫描器和文档运行时进入分层 OCI 工具链镜像；
- npm、Maven、Go module 等随项目锁文件变化的依赖走内网代理仓；
- 大型固定二进制、tar/zip 和不能作为包分发的运行时进入内网 OSS 镜像并固定 SHA-256；
- Certification 记录源码、制品之外的工具链镜像 digest 和依赖锁摘要；
- AI 负责发现更新、生成候选、验证、提交 MR 和汇总证据，人只审批新的来源、版本、摘要和工具链晋级。

首期只建设 `wuying-ci-base` 与 `wuying-ci-docs`，解决当前 Mintlify 阻塞并验证整套机制；Node、Go、Java、Android 等语言工具链在出现明确复用收益或外网不稳定证据后渐进迁移，避免一次性重做全部 CI。

仓库已经落地机器 lock/policy、固定对象校验与安全解包、离线 runtime 注入、候选 Dockerfile/流水线、Certification schema v2 工具链绑定及离线测试。内部候选镜像已构建并从 Registry 回读不可变 digest：base 为 `sha256:479b4e28b51bf96aed1715785120cc37bf8c42bf095285cfd2b3cc8d8f2e8703`，docs 为 `sha256:12290ab023a9826325772b154825dca479637137791520063e0e028f3b2e484d`。验收 run `99764105`（4-16Gi）和 `99764134`（8-32Gi）均在离线 runtime 模式完成四项文档检查并通过严格构建结果校验。

本次选择方案二：lock 标记 `active + registry-only`，正式文档任务只使用 docs 镜像 digest，运行中不下载 Mintlify framework。它先解决当前阻塞，代价是未来重建候选镜像仍需从白名单中的固定外部 URL 获取一次原始 framework。方案一要求私有、长期、不可覆盖的自定义 OSS，把候选重建也收口到内网；当前默认 Aone OSS 上传能力不满足这些条件，因此作为未来独立升级，不阻塞本次激活。SBOM、漏洞扫描和连续三次正式 Certification 仍需按后续验收执行，不能由候选验收结果代替。

## 2. Certification 的职责

Certification 不是 Aone 内建概念，而是本仓库定义的发布合格证流程。Change CI 回答“这个分支是否可以合入”，Certification 回答“这个确切的内网 `master` 提交和这批确切制品是否可以进入公开晋级阶段”。

```mermaid
flowchart TD
    A[AI 开发分支 / MR] --> B[Change CI<br/>按影响范围检查]
    B --> C{人审：内网合并}
    C -->|批准| D[内网 master<br/>固定提交 S]
    D --> E[Certification<br/>全量检查 + YY + 原制品]
    E --> F[certification.json<br/>绑定 commit、tree、run、任务和制品摘要]
    F --> G{人审：公开晋级}
    G -->|批准| H[GitHub Promote PR<br/>固定快照 P]
    H --> I[GitHub Public CI / Security]
    I --> J[公开 main<br/>固定提交 Q]
    J --> K{人审：正式发布}
    K -->|批准| L[分发已认证原制品]
```

当前 Certification 的安全边界：

- 只由内网 `master` push 触发，并按完整提交 SHA 去重；
- 完整运行多语言、兼容性、跨语言契约、文档、Changelog 和 YY 检查；
- `admission-gate` 拒绝任何非 `SUCCESS` 的必需任务；
- 通过后下载本次运行生成的 Node、Go、CLI、Android、iOS、Java 8/11 原制品；
- 生成并回验 `certification.json`，但不持有 GitHub 晋级或生产发布写身份；
- 后续 Promote 必须指定 Certification Run ID，并重新核验来源 commit 和 tree。

因此本次问题不是“生成证书的脚本报错”，而是完整检查未通过，`admission-gate` 和证书生成任务按设计没有运行。

## 3. 本次故障及证据

### 3.1 运行结果

内网 `master` 合并提交为：

```text
8cd4a1651fef047a3a3bf433cff982df312bc0dd
```

同一提交的真实运行结果：

| Pipeline | Run ID | 结果 | 文档站任务宿主 |
| --- | ---: | --- | --- |
| 旧 `wuying-sdk CI` | `99603866` | 成功 | kernel `5.10.134`，约 7 TB 文件系统 |
| `Change CI v2` | `99603867` | 成功 | kernel `5.10.134`，约 7 TB 文件系统 |
| `Certification v2` | `99603868` | 失败 | kernel `5.10.112`，约 3.4 TB 文件系统 |
| Certification 重跑 | `99609785` | 相同失败后取消 | kernel `5.10.112` |
| Certification 8C/32G 重跑 | `99611072` | 相同失败后取消 | kernel `5.10.112` |

原始 Certification 中除 `docs-site-check` 外的 Node、Go、Node/Go 兼容性、Java 8/11、CLI、Android、跨语言契约、普通文档、Changelog 和 YY 均成功。提高 CPU/内存后仍然失败，排除了 SDK 代码、计算资源不足和普通 npm 安装问题。

### 3.2 直接失败点

`docs:validate` 调用固定的 `mint 4.3.8`，再由 Mintlify CLI 在运行时下载：

```text
https://releases.mintlify.com/mint-0.0.4475.tar.gz
```

当前文件观测值：

| 项目 | 值 |
| --- | --- |
| 大小 | `67,410,070` 字节 |
| SHA-256 | `cedc981bf3f95a6e78dc363f7a4d32e5056cc2bc690744c5cdf549413dbecaae` |
| Mint CLI 错误 | `failed to install mintlify framework version 0.0.4475, RequestError` |

`docs-site/scripts/validate-site.cjs` 每次创建隔离 HOME，避免下载失败时静默复用旧缓存。这保证了校验严格性，但也意味着每一次运行都必须重新访问外部 CDN。`package-lock.json` 只锁定 `mint` npm 包，不包含该 67 MB framework；当前只固定了版本号，没有在仓库契约中固定下载内容摘要。

### 3.3 根因链路

```mermaid
flowchart LR
    A[Certification 调度到受限宿主池] --> B[docs:validate 创建全新 HOME]
    B --> C[Mint CLI 未发现本地 framework]
    C --> D[访问 releases.mintlify.com]
    D -->|RequestError| E[严格文档构建失败]
    E --> F[docs-site-check 失败]
    F --> G[admission-gate 不运行]
    G --> H[certification.json 不生成]
    H --> I[GitHub Promote 被阻断]

    J[同一提交在另一宿主池] --> K[外网下载成功]
    K --> L[Change CI / 旧 CI 成功]
```

### 3.4 问题本质

本次故障同时暴露五个结构性问题：

1. **结果依赖宿主网络**：同一提交在不同 Aone 宿主池得到不同结论。
2. **运行时下载未进入锁文件**：版本固定不等于字节固定，无法只凭 `package-lock.json` 复现。
3. **Certification 未记录工具链身份**：当前证书绑定源码和原制品，但没有绑定执行镜像 digest 与外部工具摘要。
4. **外部依赖没有分类治理**：CLI、包依赖、大型二进制和容器镜像尚未按适合的内网载体分流。
5. **重试掩盖不了确定性缺陷**：有限重试可以吸收抖动，不能解决某个执行池没有稳定外网的问题。

## 4. 目标与非目标

### 4.1 目标

- Certification 的必需检查默认不依赖任务宿主直接访问公网。
- 同一 commit、tree 和工具链 digest 在允许的平台差异内产生一致结论。
- 所有非包管理器外部二进制都有来源、版本、大小、SHA-256 和内网位置。
- 所有 CI 工具链镜像使用不可变 digest，不使用 `latest` 作为认证身份。
- Certification 能证明“源码 + 工具链 + 原制品”的完整关系。
- AI 可以自动准备工具链升级，人只审批不可变候选及风险摘要。
- 新机制先服务当前文档任务，再可复用到 CodeQL、OpenAPI generator、protoc、浏览器运行时和其他未来工具。

### 4.2 非目标

- 不在本方案中修改 `packages/` 下 SDK 运行时、公开 API 或业务测试。
- 不把所有项目依赖和 `node_modules` 烘焙进镜像。
- 不把密钥、Token、个人账号或生产凭据写入镜像、仓库或 Certification。
- 不以跳过 `docs:validate`、改成 warning 或取消完整构建换取绿色。
- 不在首期一次性迁移所有语言构建任务。
- 不用 Code 仓库存放 67 MB 及后续大型二进制。

## 5. 总体架构

```mermaid
flowchart TB
    subgraph External[受控外部来源]
        E1[npm / Maven / Go 上游]
        E2[GitHub Release / CDN tar、zip]
        E3[外部 OCI 镜像]
    end

    subgraph Sync[Toolchain Sync Gate]
        S1[来源白名单]
        S2[版本与 SHA-256 校验]
        S3[许可证 / SBOM / 漏洞扫描]
        S4[生成候选清单]
    end

    subgraph Internal[内网依赖平面]
        I1[内网 npm / Maven / Go 代理]
        I2[内网 OSS 固定对象]
        I3[内部 OCI Registry]
    end

    subgraph Images[分层 CI Toolchain]
        B[wuying-ci-base]
        D[wuying-ci-docs]
        N[wuying-ci-node 可选]
        G[wuying-ci-go 可选]
        J[wuying-ci-java 可选]
        M[wuying-ci-mobile 可选]
    end

    subgraph Pipelines[仓库流水线]
        C1[Change CI]
        C2[Certification]
        C3[Promote / Release]
    end

    E1 --> S1
    E2 --> S1
    E3 --> S1
    S1 --> S2 --> S3 --> S4
    S4 --> I1
    S4 --> I2
    S4 --> I3
    I3 --> B
    B --> D
    B --> N
    B --> G
    B --> J
    B --> M
    I1 --> Pipelines
    I2 --> Images
    D --> C1
    D --> C2
    N --> C1
    G --> C1
    J --> C2
    M --> C2
    C2 --> C3
```

该架构有两层含义：

1. **先把字节搬进内网并锁定**：解决外网可达性和内容不可验证问题。
2. **再按任务形成可复用执行环境**：解决每次安装、版本漂移和历史不可复现问题。

## 6. 外部依赖分类与载体

不是所有外部依赖都应该放进 Docker 镜像。按变化频率和使用方式分流：

| 依赖类型 | 示例 | 内网载体 | 原因 |
| --- | --- | --- | --- |
| 稳定 CLI、编译器、扫描器 | Mint CLI、protoc、OpenAPI generator、SBOM 工具 | OCI 工具链镜像 | 多任务复用，版本稳定，适合扫描和 digest 固定 |
| 项目包依赖 | npm、Maven、Go modules | 内网代理仓 | 随 lockfile 变化，不应频繁重建基础镜像 |
| 大型固定运行时 | Mintlify framework、浏览器包、模型、tar/zip | 当前预置于 digest 固定的 OCI 镜像；未来可加私有不可变 OSS | 方案二先稳定正式任务；方案一再消除候选重建的公网依赖 |
| 外部基础镜像 | Node/JDK/Go/Android 基础镜像 | 内部 OCI Registry | 避免运行时从外部 Registry 拉取 |
| 本次 SDK 交付物 | Node tgz、Java jar、Go/移动源码包 | Aone Artifact | 它们属于本次运行证据，必须绑定 Run ID 和 commit |
| 凭据和授权 | OSS AK/SK、Registry token、GitHub App token | Aone Secret / 平台身份 | 禁止进入镜像、源码和普通变量 |

默认 Aone Artifact 最长保留 90 天，适合运行制品和短期证据，不适合作为永久工具链源。当前使用内部 OCI Registry 保存正式任务所需 runtime；若未来引入方案一，原始大对象应进入获授权的自定义私有 OSS。Aone Artifact 只作为同步过程的临时交接和审计记录。

## 7. 工具链镜像分层

### 7.1 镜像族

```mermaid
flowchart TD
    A[集团受信基础镜像<br/>固定 digest] --> B[wuying-ci-base]
    B --> C[wuying-ci-docs]
    B --> D[wuying-ci-node]
    B --> E[wuying-ci-go]
    B --> F[wuying-ci-java]
    B --> G[wuying-ci-mobile]

    C --> C1[Node + mint CLI + Mintlify framework]
    D --> D1[Node 多版本测试辅助工具]
    E --> E1[Go + 静态分析工具]
    F --> F1[JDK 8/11 + Maven/Gradle 工具]
    G --> G1[Android/移动绑定固定工具]
```

### 7.2 `wuying-ci-base`

建议只放跨任务、低频变化的基础能力：

- 集团受信 Alibaba Cloud Linux 基础镜像；
- CA 证书、时区和 locale；
- `git`、`curl`、`jq`、`tar`、`unzip`、`sha256sum`；
- Python 及生成 Certification 所需的最小运行时；
- SBOM、镜像签名或摘要验证工具；
- 非敏感的 Aone CI 运行辅助工具。

不放 SDK 源码、项目依赖、用户 HOME 缓存和任何凭据。

### 7.3 `wuying-ci-docs`

首期专项镜像建议包含：

- Node `22.22.2`；
- `mint 4.3.8` 及锁定的 npm 依赖；
- Mintlify framework `0.0.4475`；
- framework 原始文件 SHA-256 和镜像内安装清单；
- 运行严格 `docs:validate` 所需的本地目录布局；
- 镜像标签、OCI labels、SBOM 和不可变 image digest。

文档脚本仍检查 `passed=true`、`build.ran=true`、`build.passed=true`，只把 framework 来源从运行时外网下载改为已验证的内网预置，不降低任何规则。

### 7.4 禁止超级镜像

不建设同时包含 Node、Go、Java、Android、Mintlify 和所有扫描器的 `wuying-ci:latest`：

- 任一工具升级都会使全部任务重新构建和回归；
- 镜像体积和拉取时间持续增长；
- 漏洞影响面扩大；
- 很难从 Certification 判断某任务实际使用的工具版本；
- 历史 tag 被覆盖后无法复现。

共享基础层、专项 profile 和不可变 digest 是默认模式。

## 8. 机器可读 Toolchain Lock

建议新增仓库级锁文件，例如 `.ci/toolchains/toolchain-lock.json`：

```json
{
  "schemaVersion": 1,
  "state": "active",
  "artifactStorageMode": "registry-only",
  "images": {
    "base": {
      "repository": "hub.docker.alibaba-inc.com/aone-base-global/wuying-ci-base",
      "tag": "2026.12.1",
      "digest": "sha256:479b4e28b51bf96aed1715785120cc37bf8c42bf095285cfd2b3cc8d8f2e8703"
    },
    "docs": {
      "repository": "hub.docker.alibaba-inc.com/aone-base-global/wuying-ci-docs",
      "tag": "node-22.22.2-mint-4.3.8-framework-0.0.4475-r1",
      "digest": "sha256:12290ab023a9826325772b154825dca479637137791520063e0e028f3b2e484d"
    }
  },
  "externalArtifacts": {
    "mintlifyFramework": {
      "source": "https://releases.mintlify.com/mint-0.0.4475.tar.gz",
      "internalObject": null,
      "size": 67410070,
      "sha256": "cedc981bf3f95a6e78dc363f7a4d32e5056cc2bc690744c5cdf549413dbecaae"
    }
  }
}
```

要求：

- 正式 CI 只读取已合入 `master` 的 lock；
- Registry 使用 tag 便于人阅读，运行身份必须使用 digest；
- OSS 对象路径同时包含版本和摘要，不允许原地覆盖；
- 来源、大小、摘要或内部位置变化必须经过独立 MR；
- lock 变更自动触发工具链策略检查和完整 Certification；
- JSON 不保存密钥，只保存公开元数据和不可变标识。

`artifactStorageMode=registry-only` 表示正式任务完全消费内部镜像，但候选重建原料尚未落入自定义 OSS。未来采用方案一时，独立 MR 将其改为 `internal-object`，并把 `internalObject` 设置为包含版本和 SHA-256 的不可变路径；不能在不具备私有、长期、不可覆盖能力时伪装成该模式。

## 9. AI-first 工具链更新流程

```mermaid
sequenceDiagram
    participant AI as AI Agent
    participant EXT as 外部来源
    participant SYNC as Toolchain Sync
    participant STORE as 内网 OSS / Registry
    participant CI as 候选 CI
    participant H as 人工审批
    participant M as 内网 master

    AI->>EXT: 检测候选版本和发布元数据
    AI->>SYNC: 创建一次性同步计划
    SYNC->>EXT: 下载允许的固定 URL
    SYNC->>SYNC: 校验大小、SHA-256、许可证、SBOM
    SYNC->>STORE: 写入版本+摘要不可变路径
    SYNC->>CI: 构建候选工具链镜像
    CI->>CI: 漏洞扫描、功能回归、断网验证
    AI->>H: 提交版本、摘要、差异、风险和回退审批卡
    H-->>AI: 批准 / 拒绝 / 要求修改
    AI->>M: 合并 toolchain lock MR
    M->>CI: 运行完整 Certification
```

人审批的不是“允许 AI 下载任意外网内容”，而是一次不可变候选：

- 来源域名和完整 URL；
- 旧版本与新版本；
- 文件大小、SHA-256、镜像 digest；
- SBOM、许可证和漏洞差异；
- 哪些 CI 任务会切换；
- 失败时回退到哪个旧 digest。

来源字节、摘要、目标路径或镜像 digest 发生变化时，原审批自动失效。

## 10. Certification 证据扩展

Certification 应从“源码 + 任务 + 制品”扩展为“源码 + 工具链 + 任务 + 制品”：

```mermaid
flowchart LR
    S[Source<br/>commit + tree] --> C[Certification]
    T[Toolchain<br/>image digest + lock digest] --> C
    R[Checks<br/>真实任务状态] --> C
    A[Artifacts<br/>ID + manifest + SHA-256] --> C
    C --> P[Promote 验证]
    P --> G[GitHub 公开快照]
    G --> L[Release 分发原制品]
```

建议在 `certification.json` 增加：

```json
{
  "toolchain": {
    "lockSha256": "<toolchain-lock-sha256>",
    "jobs": {
      "docs-site-check": {
        "image": "hub.docker.alibaba-inc.com/<namespace>/wuying-ci-docs",
        "imageDigest": "sha256:<digest>",
        "tools": {
          "node": "22.22.2",
          "mint": "4.3.8",
          "mintlifyFramework": "0.0.4475"
        },
        "externalRuntimeDownloads": []
      }
    }
  }
}
```

门禁规则：

- 必需任务使用的镜像 digest 必须存在于已审核 lock；
- Certification 任务不得把可变 tag 当成最终身份；
- `externalRuntimeDownloads` 对正式认证任务默认必须为空；
- 工具链 lock digest 不匹配时 Promote 拒绝；
- Release 仍然只分发原 Certification 产物，不因工具链加固重新构建。

## 11. Code / Aone CI 当前能力映射

现有平台能力已足以实现方案二，当前 Registry namespace 和目标执行池按 digest 拉取已通过真实验收。方案一仍需另行申请或确认自定义 OSS bucket、服务身份、私有读策略、无自动过期和不可覆盖能力。

| 需求 | 当前能力 | 约束与用途 |
| --- | --- | --- |
| 构建和推送内部镜像 | `build-image@1.0.36` | 支持内部 Registry、缓存、amd64/arm64/riscv64 和多架构；目标 namespace 需允许 Aone CI 拉取 |
| 同步外部镜像 | `sync-image` | 将允许的外部基础镜像同步到内部 Registry；需固定来源和目标 digest |
| 上传运行制品 | `upload-artifact@1.1.4` | 适合短期证据；默认制品最长 90 天，不是永久工具链源 |
| 默认 OSS 上传 | `upload-oss@0.0.12` | 默认路径公开读、默认 30 天且支持的保留期最长 90 天，不满足方案一 |
| 下载固定文件 | `download-artifact@0.1.7` | 支持明确 `run-id`、自定义 OSS、单文件保留及摘要校验后的消费 |
| 长期保存 | 自定义 OSS | 自定义存储不受默认 `retention-days` 清理；需要专用最小权限身份和生命周期策略 |
| 密钥管理 | Code/Aone CI Secret | 保存 OSS/Registry 凭据；不能进入普通变量、日志、镜像层或 artifact |
| YAML/组件静态检查 | `a1 ci yaml lint`、组件元数据 | 只证明配置可解析，不能代替真实镜像拉取和断网运行验收 |

不把普通 Aone Artifact 作为永久工具链仓库：即使 `download-artifact` 可以通过 `run-id` 跨运行获取，默认制品仍最多保留 90 天，且把长期依赖绑定到某个历史 Pipeline Run 会增加删除和续期风险。

## 12. 文件级改造范围

以下仓库侧改造已实施；本分支完成 Registry-only active 切换，平台正式 Certification 仍按后续阶段验收：

| 路径 | 本分支结果 |
| --- | --- |
| `.ci/toolchains/toolchain-lock.json` | 新增工具链镜像、外部对象、版本和摘要契约 |
| `.ci/images/base/Dockerfile` | 新增跨任务基础镜像定义 |
| `.ci/images/docs/Dockerfile` | 新增文档工具链镜像定义，预置 Mintlify framework |
| `.ci/toolchains/policies.json` | 定义允许来源域名、对象类型、摘要算法和禁止项 |
| `.aoneci/toolchain-sync.yml` | 人工触发固定来源验证和候选镜像构建，无发布身份；私有不可变 OSS、SBOM 和漏洞扫描待后续接入 |
| `.aoneci/toolchain-acceptance.yml` | 用固定候选 digest 在两种资源规格运行离线四项检查并归档证据 |
| `.aoneci/include/jobs/docs-site-check.yaml` | 使用已验收 docs image digest，不再为 framework 外部下载增加重试 |
| `docs-site/scripts/validate-site.cjs` | 从锁定本地 framework 运行，继续严格检查 JSON build 结果 |
| `scripts/ci/cicd_v2.py` | Certification 创建/核验增加 toolchain lock 和 image digest |
| `.aoneci/include/jobs/certification.yaml` | 收集工具链证据并写入 Certification |
| `.aoneci/promote-github-v2.yml` | `cert-verify` 从来源提交重新计算工具链证据，不重复构建 |
| `scripts/ci/*test*`、`scripts/docs.test.mjs` | 增加摘要错误、外网禁用、镜像漂移和回退测试 |
| `docs/docs-site-ci.md` | 更新文档站 framework 内网来源与升级规则 |
| `.aoneci/README.md`、`docs/ci-cd.md` | 更新工具链治理、运行手册和故障归属 |

实现没有修改 `packages/` SDK 运行时。当前 lock 明确为 `active + registry-only`，`internalObject=null` 是刻意选择的过渡契约：它证明正式任务使用内部镜像，但不声称候选重建已经拥有长期内网对象源。

## 13. 分阶段落地

### 阶段 0：恢复当前流程但不伪装为长期完成

- 由 Aone 平台确认 pipeline `367038` 的执行池和 `releases.mintlify.com:443` 可达性，或把它迁移到与 `367037` 一致的可用执行池。
- 网络恢复后重新运行原 master Certification，证明当前发布流程可继续。
- 保留下载失败为阻断，不跳过 `docs:validate`。
- 该阶段只恢复服务，不宣称已经消除外网依赖。

### 阶段 1：建立工具链契约和内网对象镜像（方案一，未来可选）

- 申请专用 Registry namespace、OSS bucket 和最小权限机器身份。
- 新增 toolchain lock 和来源策略文件。
- 将 `mint-0.0.4475.tar.gz` 写入版本+摘要不可变 OSS 路径。
- 同步任务校验文件大小和 SHA-256，并输出来源、内部对象和审计记录。
- 验证对象不能被同路径覆盖；如平台不能原生禁止覆盖，写入前后精确回读并由流程拒绝已存在对象。

### 阶段 2：构建 `base + docs` 镜像并切换文档任务（当前方案二）

- 使用 Aone `build-image` 构建候选镜像并推送内部 Registry。
- 已生成工具版本清单并回读最终 image digest；SBOM 与漏洞报告仍待补齐。
- 已在 4-16Gi 和 8-32Gi 上使用候选 digest 运行文档全检查。
- 已用 `WUYING_TOOLCHAIN_OFFLINE_REQUIRED=true` 和离线 npm 模式验证四项检查。
- 人已审批候选；本分支更新 toolchain lock，Certification 将使用固定 digest。

### 阶段 3：扩展 Certification 和 Promote 证据

- Certification 记录 lock SHA-256、每个必需任务的 image digest 和工具版本。
- 证书生成器拒绝可变 tag、未知 digest 和未审核工具链。
- Promote 复核工具链证据与来源 tree，不重跑 SDK 构建。
- 完成真实 Aone Run → Certification → Promote dry-run 验收。

### 阶段 4：按证据渐进扩展其他 profile

满足任一条件时才建立新的专项镜像：

- 同一外部工具在两个以上必需任务重复下载；
- 外网失败已经造成 Change CI 或 Certification 阻塞；
- 安装耗时成为主要 CI 瓶颈；
- 工具需要统一许可证、漏洞或版本治理；
- 历史构建无法按现有方式复现。

优先顺序建议：文档 → Android/移动工具 → Java 多 JDK → Node 多版本 → Go。包依赖仍走内网代理，不因新增 profile 改成镜像内固定。

## 14. 安全与供应链要求

- 外部来源采用域名和路径白名单，不允许任务接收任意 URL。
- 同步必须使用完整版本 URL，下载后校验大小和 SHA-256；能验证发布签名时同时验证签名。
- 内网对象路径、镜像 tag 和 digest 写入审计记录；正式任务只信任 digest。
- 禁止覆盖已经获批的 OSS 对象、镜像 tag 和工具链版本；修订使用新的 `-rN`。
- 工具链镜像生成 SBOM 并执行漏洞扫描；阻断规则和临时豁免必须有期限及批准人。
- Dockerfile 不使用未固定的远端脚本管道，不把 Secret 写入 `ARG`、`ENV`、layer 或构建日志。
- 构建使用的 Registry/OSS 身份只允许写指定前缀；Certification 身份默认只读。
- 外部同步入口与 SDK 发布入口分离，工具链同步成功不能直接触发 npm、anpm 或 GitHub 发布。
- 公开 GitHub CI 仍在公开 Runner 上验证公开环境，不用内网镜像掩盖公共依赖解析问题。

## 15. 验收标准

### 15.1 功能验收

- Aone 文档任务在明确阻断 `releases.mintlify.com` 的环境中仍可完成严格构建。
- `docs:check-api`、`docs:check-examples`、`docs:validate`、`docs:links` 全部执行且保持阻断语义。
- toolchain lock 中版本、大小、摘要或 image digest 任一错误都会在使用前失败。
- Registry-only 模式下镜像内 runtime 不存在时明确失败，不回退公网下载；internal-object 模式上线后再验收对象缺失错误。
- 同一 commit、tree 和工具链 digest 重跑得到一致的任务选择和证据结构。

### 15.2 供应链验收

- 候选镜像有 SBOM、漏洞扫描、来源和构建 Run ID。
- 正式任务的日志能打印非敏感的 image digest、lock digest 和工具版本。
- Certification 包含 toolchain lock SHA-256 和 `docs-site-check` image digest。
- Promote 对未知或变化的 toolchain digest 明确拒绝。
- 无 Secret 出现在镜像 history、artifact、日志或仓库文件中。

### 15.3 平台验收

- 内部 Registry namespace 能被所有目标 Aone 执行池按 digest 拉取。
- 方案一上线后，OSS 对象可由同步身份写入、Certification 或构建身份只读；方案二不把此项作为前提。
- amd64 首期镜像覆盖当前 Runner；引入 arm64 Runner 前完成多架构真实拉取验收。
- 连续至少三次 Certification 在不同宿主上通过文档任务。
- 旧镜像 digest 在回退窗口内仍可拉取，且回退不需要重新访问公网。

## 16. 回退与故障处理

- toolchain lock 保留上一个已认证 digest；新镜像失败时通过独立 MR 回退 lock，不覆盖 tag。
- 旧镜像按审计周期保留；方案一上线后，内网 OSS 对象也不得因新版本上线立即删除。
- 同步失败只影响新工具链候选，现有 Certification 继续使用旧 digest。
- Registry 拉取故障时停止 Certification，不自动切换到公网或可变 tag。
- 摘要不一致视为供应链事件，停止使用该对象并重新获取来源证据，不能只更新 lock 迎合新字节。
- 阶段 2 完成前，阶段 0 的执行池修复作为临时回退；阶段 2 验收后取消运行时公网下载能力。

## 17. 所有权与审批

| 对象 | 主要负责人 | 人工审批点 |
| --- | --- | --- |
| SDK 包内构建和测试入口 | 各 SDK owner | 业务/API 变化 |
| Toolchain policy、镜像、OSS 路径 | CI/CD owner | 新来源、新工具、权限扩大 |
| 工具版本候选和升级 MR | AI 准备，CI/CD owner 复核 | 版本、摘要、SBOM、漏洞和回退 |
| Registry/OSS 机器身份 | 平台/CI 管理员 | 创建、权限变更和轮换 |
| Certification | Aone 可信任务 | 不单独人工签证；必须满足机器门禁 |
| GitHub Promote | AI 执行准备 | 人审批固定 Certification 和公开范围 |
| 正式发布 | AI 执行准备 | 人审批固定 Q、版本、渠道和原制品摘要 |

工具链更新审批不能代替公开晋级和正式发布审批；它只允许新的执行环境进入候选和认证范围。

## 18. 实施前待确认项

1. 方案一是否确有需求；若需要，再确认自定义 OSS bucket、endpoint、生命周期、不可变策略和审计保留期。
2. Aone 是否提供镜像签名/准入能力；没有时至少固定 digest、生成 SBOM 并保留扫描报告。
3. 首期镜像是否只支持当前 amd64 Runner，何时需要 amd64/arm64 多架构。
4. 工具链漏洞阻断等级、例外批准人和最长豁免时间。
5. `wuying-ci-base` 是仓库专用还是后续由团队公共 CI 基础镜像承接。
6. Registry 旧 digest 的保留与清理策略，确保回退窗口不依赖重新访问公网。

上述基础设施信息确认后，再从本方案拆出实施 MR；实施 MR 不与工具链升级、SDK 业务变更或正式发布混在同一个审批中。
