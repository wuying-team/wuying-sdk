/**
 * =============================================================
 * 客户配置文件 - Customer Configuration
 * =============================================================
 * 
 * 【需要客户修改】此文件包含需要客户根据自身环境配置的参数
 * 
 * 修改说明：
 * 1. 将 ACCESS_KEY_ID 替换为您的阿里云 AccessKey ID
 * 2. 将 ACCESS_KEY_SECRET 替换为您的阿里云 AccessKey Secret
 * 3. END_USER_ID 可以设置为您的终端用户 ID
 * 4. RESOURCE_ID 设置为您的云桌面/云应用资源 ID
 * 
 * 获取 AccessKey：
 * 登录阿里云控制台 -> 用户信息管理 -> 创建 AccessKey
 * https://ram.console.aliyun.com/
 * 
 * 获取 Resource ID：
 * 登录无影控制台 -> 云桌面/云应用 -> 复制资源 ID
 */

// =============================================================
// 【必须修改】阿里云访问密钥
// =============================================================

/**
 * AccessKey ID
 * 从阿里云控制台获取，格式类似: LTAI5txxxxxxxxxxxxxx
 */
export const ACCESS_KEY_ID = 'YOUR_ACCESS_KEY_ID';  // ← 修改这里

/**
 * AccessKey Secret
 * 从阿里云控制台获取，格式类似: xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
 */
export const ACCESS_KEY_SECRET = 'YOUR_ACCESS_KEY_SECRET';  // ← 修改这里

// =============================================================
// 【建议修改】终端用户配置
// =============================================================

/**
 * 终端用户 ID
 * 用于标识当前使用 SDK 的用户
 * 可以自定义，建议使用有意义的标识符
 */
export const END_USER_ID = 'your-user-id';  // ← 修改这里

// =============================================================
// 【可选修改】ASP 流化配置
// =============================================================

/**
 * 云桌面/云应用 Resource ID
 * 从无影控制台获取，格式类似: ecd-xxxxxxxxxxxx
 * 如果不设置，将使用 Agent 的默认 runtimeId
 */
export const RESOURCE_ID = '';  // ← 如有需要请修改

/**
 * 流化类型
 * - 'desktop': 云桌面模式
 * - 'app': 云应用模式
 */
export const STREAM_TYPE: 'desktop' | 'app' = 'desktop';  // ← 按需修改

/**
 * 打开方式
 * - 'inline': 内嵌在页面中
 * - 'newTab': 在新标签页中打开
 */
export const OPEN_TYPE: 'inline' | 'newTab' = 'inline';  // ← 按需修改

// =============================================================
// 【无需修改】API 端点配置
// =============================================================

/**
 * AppStream API 端点
 * 通常情况下不需要修改
 */
export const APPSTREAM_ENDPOINT = 'https://appstream-center.cn-hangzhou.aliyuncs.com';
