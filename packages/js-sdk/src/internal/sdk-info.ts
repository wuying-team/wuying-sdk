import { version } from '../../package.json';

// 构建工具仅注入本 SDK 仓库的提交号；直接使用源码时明确为 devel，不读取宿主应用版本。
declare const __WUYING_SDK_BUILD__: string;
export const SDK_NAME = 'wuying-sdk-nodejs';
export const SDK_VERSION = version;
export const SDK_BUILD = typeof __WUYING_SDK_BUILD__ === 'string' ? __WUYING_SDK_BUILD__ : 'devel';
