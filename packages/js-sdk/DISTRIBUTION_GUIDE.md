# Wuying SDK - 分发包使用说明

## 概述

本目录包含三种分发包生成方式，适用于不同的使用场景。

## 前置要求

- **Node.js >= 22.12.0** - [下载安装](https://nodejs.org/)；构建基线 `22.22.2`，不再支持 Node 18/20。
- **npm** - 随 Node.js 一起安装

## 分发包类型

### 1. 完整分发包 (`npm run release`)

**适用场景**: 需要在其他环境中同时使用 SDK 和 Demo

**包含内容**:
- Node.js SDK (CommonJS + ES Module)
- Browser SDK (ES Module)
- Demo 源代码和构建产物
- 完整的配置文件

**使用方法**:
```bash
npm run release
```

**输出目录**: `dist-release/wuying-sdk-release/`

**目录结构**:
```
wuying-sdk-release/
├── README.md
├── sdk/
│   ├── nodejs/          # Node.js SDK
│   └── browser/         # Browser SDK
└── demo/                # Demo (可独立运行)
    ├── browser/         # 构建产物 (可部署)
    ├── package.json
    └── vite.config.ts
```

### 2. Shell 脚本分发包 (`npm run release:sh`)

**适用场景**: 类 Unix 系统，快速构建

**使用方法**:
```bash
npm run release:sh
```

**输出目录**: `dist-release/wuying-sdk-release/`

### 3. Standalone 分发包 (`npm run standalone`)

**适用场景**: 只需要浏览器 Demo，可以直接部署

**包含内容**:
- 构建好的浏览器 Demo (HTML + JS + CSS)
- 可以直接部署到静态服务器

**使用方法**:
```bash
npm run standalone
```

**输出目录**: `dist-release/wuying-sdk-standalone/`

## 使用分发包

### Node.js 环境

```javascript
// CommonJS
const { Client, CloudClient, getAuthCode } = require('./sdk/nodejs/index.js');

// ES Module
import { Client, CloudClient, getAuthCode } from './sdk/nodejs/index.mjs';

// 使用示例
const akskClient = new CloudClient({
  endpoint: 'https://appstream-center.cn-hangzhou.aliyuncs.com',
  accessKeyID: 'your-access-key-id',
  accessKeySecret: 'your-access-key-secret',
});
```

### 浏览器环境 - 直接部署

将 `demo/browser/` 目录中的所有文件部署到静态服务器：

```bash
# Python
cd demo/browser
python3 -m http.server 8080

# Node.js
npx serve demo/browser

# 或使用 Nginx、Apache 等
```

### 浏览器环境 - 集成到自己的项目

```html
<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>My App</title>
</head>
<body>
  <script type="module">
    import { Client, CloudClient } from './sdk/browser/index.mjs';

    // 使用 SDK
    const client = new Client({ authCode }, { clientId: 'my-app' });
  </script>
</body>
</html>
```

### Demo 开发模式

```bash
cd demo
npm install
npm run dev
```

访问 http://localhost:3000

### Demo 构建

```bash
cd demo
npm install
npm run build
```

构建产物在 `demo/browser/` 目录。

## 常见问题

### Q: 为什么不能直接打开 HTML 文件？

A: 由于浏览器的 CORS 安全策略，通过 `file://` 协议打开的页面无法正确加载模块。必须通过 HTTP 服务器访问。

### Q: 如何部署到生产环境？

A: 将 `demo/browser/` 目录中的所有文件复制到你的 Web 服务器（如 Nginx、Apache、CDN 等）。

### Q: 需要配置什么？

A: 使用时需要配置：
- AccessKey ID
- AccessKey Secret
- End User ID
- Resource ID (用于 ASP 流化)

### Q: 支持哪些浏览器？

A: 支持所有现代浏览器（Chrome、Firefox、Safari、Edge），需要支持 ES2020+。

## 技术支持

- 文档: 查看 README.md
- 问题反馈: 提交 Issue
