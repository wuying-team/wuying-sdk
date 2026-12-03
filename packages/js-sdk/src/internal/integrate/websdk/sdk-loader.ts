/**
 * WuyingWebSDK Loader
 * 
 * 负责将内置的 WuyingWebSDK.js 动态加载到页面中。
 * 这样用户无需手动引入外部的 WebSDK 脚本。
 * 
 * 注意：WuyingWebSDK.js 的内容在构建时被直接嵌入到这个模块中，
 * 运行时通过创建 <script> 标签注入到页面中，无需网络请求。
 */

import { WUYING_WEB_SDK_SOURCE } from './sdk-source.generated';
import { Logger } from '../../../config/config';

let isLoaded = false;
let loadPromise: Promise<void> | null = null;

/**
 * 动态加载 WuyingWebSDK 到页面中
 * 
 * @param logger 可选的日志器
 * @returns Promise，在 WebSDK 加载完成后 resolve
 */
export function loadWuyingWebSDK(logger?: Logger): Promise<void> {
  logger?.debug('[sdk-loader] loadWuyingWebSDK called');
  logger?.debug('[sdk-loader] WUYING_WEB_SDK_SOURCE type:', typeof WUYING_WEB_SDK_SOURCE);
  logger?.debug('[sdk-loader] WUYING_WEB_SDK_SOURCE length:', WUYING_WEB_SDK_SOURCE?.length);
  logger?.debug('[sdk-loader] isLoaded:', isLoaded);
  logger?.debug('[sdk-loader] loadPromise:', loadPromise);
  logger?.debug('[sdk-loader] window.Wuying:', typeof (window as any).Wuying);
  
  // 如果已经加载，直接返回
  if (isLoaded) {
    logger?.debug('[sdk-loader] Already loaded, returning');
    return Promise.resolve();
  }

  // 如果正在加载中，返回现有的 Promise
  if (loadPromise) {
    logger?.debug('[sdk-loader] Already loading, returning existing promise');
    return loadPromise;
  }

  loadPromise = new Promise((resolve, reject) => {
    try {
      // 检查是否已经存在 Wuying 全局对象
      if (typeof (window as any).Wuying !== 'undefined') {
        logger?.debug('[sdk-loader] Wuying global already exists');
        isLoaded = true;
        loadPromise = null;
        resolve();
        return;
      }

      // 检查 SDK 内容是否有效（WuyingWebSDK.js 约 207KB，如果太小说明未正确注入）
      logger?.debug('[sdk-loader] Checking SDK source validity...');
      if (!WUYING_WEB_SDK_SOURCE || WUYING_WEB_SDK_SOURCE.length < 100000) {
        logger?.error('[sdk-loader] SDK source invalid:', {
          exists: !!WUYING_WEB_SDK_SOURCE,
          length: WUYING_WEB_SDK_SOURCE?.length
        });
        reject(new Error(
          'wuying: WuyingWebSDK source not available. ' +
          'This may happen if the SDK was not built correctly.'
        ));
        loadPromise = null;
        return;
      }

      logger?.debug('[sdk-loader] SDK source valid, creating script element...');
      
      // 直接注入内置的 SDK 内容，无需网络请求
      const script = document.createElement('script');
      script.type = 'text/javascript';
      script.textContent = WUYING_WEB_SDK_SOURCE;
      
      // 使用 MutationObserver 监听 script 执行完成
      // 因为内联脚本在添加到 DOM 后会同步执行，不会触发 onload
      const observer = new MutationObserver(() => {
        // 检查 Wuying 是否已经被脚本定义
        if (typeof (window as any).Wuying !== 'undefined') {
          logger?.debug('[sdk-loader] Wuying detected after script execution');
          observer.disconnect();
          isLoaded = true;
          loadPromise = null;
          resolve();
        }
      });
      
      // 监听 document.head 的变化
      observer.observe(document.head, { childList: true, subtree: true });
      
      // 将脚本添加到页面中（会同步执行）
      logger?.debug('[sdk-loader] Appending script to document.head...');
      document.head.appendChild(script);
      logger?.debug('[sdk-loader] Script appended, waiting for execution...');
      
      // 备用方案：使用 setTimeout 检查（如果 MutationObserver 没有触发）
      setTimeout(() => {
        observer.disconnect();
        if (typeof (window as any).Wuying !== 'undefined') {
          logger?.debug('[sdk-loader] Wuying detected via setTimeout');
          isLoaded = true;
          loadPromise = null;
          resolve();
        } else {
          logger?.error('[sdk-loader] Wuying not found after script execution');
          logger?.error('[sdk-loader] window keys:', Object.keys(window).filter(k => k.toLowerCase().includes('wuying')));
          loadPromise = null;
          reject(new Error(
            'wuying: WuyingWebSDK executed but Wuying global not found. ' +
            'The SDK may have failed to initialize.'
          ));
        }
      }, 100);
      
    } catch (error) {
      logger?.error('[sdk-loader] Unexpected error:', error);
      loadPromise = null;
      reject(error);
    }
  });

  return loadPromise;
}

/**
 * 检查 WuyingWebSDK 是否已加载
 */
export function isWuyingWebSDKLoaded(): boolean {
  return isLoaded || typeof (window as any).Wuying !== 'undefined';
}
