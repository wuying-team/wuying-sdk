/**
 * 无影 SDK - 浏览器 IIFE 入口
 * 将所有导出挂载到全局对象 globalThis.WuyingSDK，供 <script> 标签直接引用
 */
import * as SDK from './index';
(globalThis as any).WuyingSDK = SDK;
