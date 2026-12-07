#!/usr/bin/env node

/**
 * 生成 sdk-source.generated.ts 文件
 * 将 WuyingWebSDK.js 的内容嵌入到 TypeScript 模块中
 */

import fs from 'fs';
import path from 'path';

const wuyingWebSDKPath = path.join(__dirname, '../src/internal/integrate/websdk/WuyingWebSDK.js');
const outputPath = path.join(__dirname, '../src/internal/integrate/websdk/sdk-source.generated.ts');

const wuyingWebSDKSource = fs.readFileSync(wuyingWebSDKPath, 'utf-8');

const output = `/**
 * 此文件由 scripts/generate-sdk-source.ts 自动生成
 * 不要手动修改此文件
 */

/**
 * WuyingWebSDK.js 的完整内容
 */
export const WUYING_WEB_SDK_SOURCE = ${JSON.stringify(wuyingWebSDKSource)};
`;

fs.writeFileSync(outputPath, output, 'utf-8');
console.log('Generated sdk-source.generated.ts');
console.log(`  Size: ${(wuyingWebSDKSource.length / 1024).toFixed(2)} KB`);
