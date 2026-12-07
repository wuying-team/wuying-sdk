/**
 * Config 模块统一导出
 */

// 类型导出使用 export type 语法
export type { UserConfig, Logger, Config } from './config';
// 值导出使用 export 语法
export { InternalConfig, mergeToInternal } from './config';
