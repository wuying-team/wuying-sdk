#!/usr/bin/env node
/**
 * Verify the actual npm tarball in a fresh, offline consumer directory.
 *
 * Run after the SDK build and API document are ready:
 *   node scripts/test-package-artifacts.mjs [path/to/wuying-team-wuying-sdk-1.0.0.tgz]
 *
 * This script never builds, publishes, opens a browser, or calls a live service.
 * It creates only task artifacts and disposable consumer fixtures under
 * artifacts/nodejs-sdk-YYYYMMDD (Asia/Shanghai date), or beside a supplied
 * tarball whose real directory must be inside this SDK's artifacts directory.
 * Package content is inspected without printing
 * potential secret values. CJS, ESM, and TypeScript checks run serially.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { builtinModules, createRequire } from 'node:module';

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const calendar = Object.fromEntries(new Intl.DateTimeFormat('en', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
}).formatToParts(new Date()).filter(part => ['year', 'month', 'day'].includes(part.type)).map(part => [part.type, part.value]));
const verificationDate = `${calendar.year}-${calendar.month}-${calendar.day}`;
const output = process.argv[2] ? dirname(resolve(process.argv[2]))
  : join(root, 'artifacts', `nodejs-sdk-${verificationDate.replaceAll('-', '')}`);
const documentation = 'docs/NodeJS-SDK-API-V3.md';
const streamDocumentation = 'docs/流式消息接入指南-v1.md';
// 与package.json白名单保持一致；明确包含升级指南，不放宽其他文件检查。
const upgradeDocumentation = 'docs/消息合批升级与接入变更指南-V1.md';
const publicDocumentation = [
  'docs/统一Client与桌面创建.md',documentation, 'docs/V1-V3-迁移接口对照.md', 'docs/NodeJS-SDK-API-V3-核验记录.md', streamDocumentation, 'docs/群目录分页与元数据对账接入指南-V1.md', upgradeDocumentation, 'docs/JS-新版交互接入.md', 'docs/JS-OpenIM退役与迁移.md'];
const packageName = '@wuying-team/wuying-sdk';
const checks = [];
const hostRequire = createRequire(import.meta.url);
const embeddedSDKSource = readFileSync(join(root, 'src/internal/integrate/websdk/WuyingWebSDK.js'), 'utf8');
const sensitiveField = /^(?:authCode|loginToken|accessKeySecret|imToken)$/i;
const maxEmbeddedSourceLength = 2 * 1024 * 1024;
const maxEmbeddedDepth = 3;

function inspectCredentialValue(file, value) {
  const placeholder = !value || /^(?:fixture[-_]|test[-_]|mock[-_]|YOUR_|your[-_]|<|\[|\$\{|process\.|authCode$|loginToken$|accessKeySecret$)/i.test(value)
    || /^(?:initial|current|token|undefined)$/.test(value) || /占位|示例|令牌|凭证|填写|替换/.test(value);
  assert(placeholder, `Hardcoded credential detected in ${file}`);
}

function inspectCredentialUrls(file, text) {
  // A closing source quote ends the query value. '?LoginToken=' + token is
  // therefore empty here; a literal '?LoginToken=opaque-value' is inspected.
  const query = /(?:^|[?&])(authCode|loginToken|accessKeySecret|imToken)=([^&#\s"'`\\]*)/gi;
  for (const match of text.matchAll(query)) {
    let value = match[2];
    try { value = decodeURIComponent(value); } catch { /* Inspect undecodable input as written. */ }
    inspectCredentialValue(file, value);
  }
}

function inspectCredentialText(file, text) {
  const literal = /["']?(?:authCode|loginToken|accessKeySecret|imToken)["']?\s*[:=]\s*["']([^"'\r\n]*)["']/gi;
  for (const match of text.matchAll(literal)) inspectCredentialValue(file, match[1]);
  inspectCredentialUrls(file, text);
}

function inspectCredentialJson(file, value, depth = 0) {
  assert(depth <= 12, `Credential JSON nesting limit exceeded in ${file}`);
  if (typeof value === 'string') { inspectCredentialText(file, value); return; }
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    if (sensitiveField.test(key) && typeof item === 'string') inspectCredentialValue(file, item);
    inspectCredentialJson(file, item, depth + 1);
  }
}

function inspectCredentialCode(file, content, depth = 0, fragment = false) {
  assert(depth <= maxEmbeddedDepth, `Embedded SDK source nesting limit exceeded in ${file}`);
  if (depth) assert(content.length <= maxEmbeddedSourceLength, `Embedded SDK source size limit exceeded in ${file}`);
  const ts = hostRequire(join(root, 'node_modules', 'typescript'));
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  if (!fragment) assert.equal(source.parseDiagnostics.length, 0, `Credential source syntax invalid in ${file}`);
  const stringValue = node => {
    if (!node) return undefined;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isTypeAssertionExpression(node) || ts.isNonNullExpression(node)
      || ts.isSatisfiesExpression(node)) return stringValue(node.expression);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = stringValue(node.left), right = stringValue(node.right);
      if (left !== undefined && right !== undefined) return left + right;
    }
    return undefined;
  };
  const fieldName = node => {
    if (!node) return undefined;
    if (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    if (ts.isComputedPropertyName(node)) return stringValue(node.expression);
    if (ts.isPropertyAccessExpression(node)) return fieldName(node.name);
    if (ts.isElementAccessExpression(node)) return stringValue(node.argumentExpression);
    return undefined;
  };
  const inspectString = node => {
    const text = node.text;
    inspectCredentialUrls(file, text);
    const declaration = node.parent;
    const knownVariable = ts.isVariableDeclaration(declaration) && fieldName(declaration.name) === 'WUYING_WEB_SDK_SOURCE';
    if (knownVariable || text === embeddedSDKSource) {
      inspectCredentialCode(`${file}:embedded-sdk-source`, text, depth + 1);
    } else if (/^\s*[\[{]/.test(text) && text.length <= maxEmbeddedSourceLength) {
      let value;
      try { value = JSON.parse(text); } catch { inspectCredentialText(file, text); return; }
      inspectCredentialJson(file, value);
    } else {
      // Decode ordinary string literals before examining textual credentials;
      // never scan escaped bytes of the enclosing JavaScript source as text.
      inspectCredentialText(file, text);
    }
  };
  const visit = node => {
    let name, initializer;
    if (ts.isPropertyAssignment(node) || ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)
      || ts.isParameter(node) || ts.isBindingElement(node)) { name = fieldName(node.name); initializer = node.initializer; }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) { name = fieldName(node.left); initializer = node.right; }
    if (sensitiveField.test(name ?? '')) {
      const value = stringValue(initializer);
      if (value !== undefined) inspectCredentialValue(file, value);
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) inspectString(node);
    if (ts.isTemplateExpression(node)) {
      inspectCredentialText(file, node.head.text);
      for (const span of node.templateSpans) inspectCredentialText(file, span.literal.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  // Comments are shipped text too: an AST's omitted trivia is not an exemption.
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, content);
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    if (token === ts.SyntaxKind.SingleLineCommentTrivia || token === ts.SyntaxKind.MultiLineCommentTrivia) {
      inspectCredentialText(file, scanner.getTokenText());
    }
  }
}

function inspectCredentialLiterals(file, content) {
  if (file.endsWith('.map')) {
    const map = JSON.parse(content);
    // sourcesContent 也可能包含版本信息引用的 package.json；按源文件类型解析，
    // JSON 仍递归检查凭据字段，不能把它跳过或当成 TypeScript 误报语法错误。
    const { sourcesContent, ...metadata } = map;
    inspectCredentialJson(file, metadata);
    assert(!map.sourcesContent || Array.isArray(map.sourcesContent), `Invalid source map content in ${file}`);
    for (const [index, source] of (map.sourcesContent ?? []).entries()) {
      if (source !== null) {
        assert.equal(typeof source, 'string', `Invalid source map content in ${file}`);
        const label = `${file}:source-${index}`;
        const sourceName = map.sources?.[index];
        if (typeof sourceName === 'string' && sourceName.endsWith('.json')) {
          inspectCredentialJson(label, JSON.parse(source));
        } else {
          inspectCredentialCode(label, source);
        }
      }
    }
  } else if (/\.(?:js|mjs|ts|mts)$/.test(file)) {
    inspectCredentialCode(file, content);
  } else if (file.endsWith('.json')) {
    inspectCredentialJson(file, JSON.parse(content));
  } else if (file.endsWith('.md')) {
    const text = content.replace(/^```(ts|typescript|js|javascript|mjs|cjs|json)\r?\n([\s\S]*?)\r?\n```/gm, (_block, language, code) => {
      if (language === 'json') inspectCredentialJson(file, JSON.parse(code));
      else inspectCredentialCode(file, code, 0, true);
      return '';
    });
    inspectCredentialText(file, text);
  } else inspectCredentialText(file, content);
}

function credentialScannerSelfTest() {
  const embedded = code => `const WUYING_WEB_SDK_SOURCE = ${JSON.stringify(code)};`;
  const sourceMap = (code, name = 'fixture.ts') => JSON.stringify({ version: 3, sources: [name], sourcesContent: [code] });
  const allowed = [
    ['fixture.js', "const url = '?LoginToken=' + owner.loginToken + '&SessionId=' + owner.sessionId;"],
    ['fixture.js', embedded("const url = '?LoginToken=' + owner.loginToken + '&SessionId=' + owner.sessionId;")],
    ['fixture.js', "const request = { LoginToken: 'fixture-token', AuthCode: 'YOUR_AUTH_CODE' };"],
    ['fixture.js', "const url = '?LoginToken=YOUR_LOGIN_TOKEN&SessionId=fixture-session';"],
    ['fixture.js', 'const LoginToken = `fixture-token`;'],
    ['fixture.js.map', sourceMap(embedded("const url = '?LoginToken=' + owner.loginToken;"))],
    ['fixture.js.map', sourceMap(JSON.stringify({ name: '@wuying-team/wuying-sdk', version: '1.0.0' }), '../package.json')],
    ['fixture.js.map', sourceMap(JSON.stringify({ fixture: { loginToken: 'fixture-token' } }), 'fixture.json')],
    ['fixture.md', '```js\nconst LoginToken = "fixture-token";\n```'],
  ];
  const rejected = [
    ['fixture.js', "const request = { LoginToken: 'synthetic-hardcoded-credential' };"],
    ['fixture.js', "const LoginToken = 'synthetic-hardcoded-credential';"],
    ['fixture.js', "request['LoginToken'] = 'synthetic-hardcoded-credential';"],
    ['fixture.js', "const request = { ['LoginToken']: 'synthetic-hardcoded-credential' };"],
    ['fixture.js', 'const LoginToken = `synthetic-hardcoded-credential`;'],
    ['fixture.js', "const request = { LoginToken: 'function f(){return 1;}' };"],
    ['fixture.js', `const LoginToken = ${JSON.stringify('synthetic-hardcoded-' + 'x'.repeat(2048))};`],
    ['fixture.js', `const payload = ${JSON.stringify(JSON.stringify({ LoginToken: 'synthetic-hardcoded-credential' }))};`],
    ['fixture.js', `const note = ${JSON.stringify('LoginToken: "synthetic-hardcoded-credential"')};`],
    ['fixture.json', JSON.stringify({ description: "LoginToken: 'synthetic-hardcoded-credential'" })],
    ['fixture.js', `const payload = ${JSON.stringify(JSON.stringify({ description: "LoginToken: 'synthetic-hardcoded-credential'" }))};`],
    ['fixture.js', "const note = `LoginToken: 'synthetic-hardcoded-credential' ${owner.id}`;"],
    ['fixture.ts', "const LoginToken = 'synthetic-hardcoded-credential'!;"],
    ['fixture.js', "// LoginToken: 'synthetic-hardcoded-credential'\nconst request = {};"],
    ['fixture.js', "const url = '?LoginToken=synthetic-hardcoded-credential&SessionId=synthetic-session';"],
    ['fixture.js', embedded("const LoginToken = 'synthetic-hardcoded-credential';")],
    ['fixture.js.map', sourceMap("const LoginToken = 'synthetic-hardcoded-credential';")],
    ['fixture.js.map', sourceMap(embedded("const LoginToken = 'synthetic-hardcoded-credential';"))],
    ['fixture.js.map', sourceMap(JSON.stringify({ nested: { loginToken: 'synthetic-hardcoded-credential' } }), 'fixture.json')],
    ['fixture.js.map', sourceMap(JSON.stringify({ description: "LoginToken: 'synthetic-hardcoded-credential'" }), 'fixture.json')],
    ['fixture.md', '```js\nconst LoginToken = "synthetic-hardcoded-credential";\n```'],
    ['fixture.md', 'LoginToken: "synthetic-hardcoded-credential"'],
  ];
  for (const [file, content] of allowed) assert.doesNotThrow(() => inspectCredentialLiterals(file, content));
  for (const [file, content] of rejected) assert.throws(() => inspectCredentialLiterals(file, content), /Hardcoded credential detected/);
  assert.throws(() => inspectCredentialLiterals('fixture.js.map', sourceMap('const value = 1;', 'fixture.json')), SyntaxError);
  assert.throws(() => inspectCredentialLiterals('fixture.js', embedded(' '.repeat(maxEmbeddedSourceLength + 1))), /source size limit exceeded/);
  let nested = "const LoginToken = 'fixture-token';";
  for (let index = 0; index <= maxEmbeddedDepth; index++) nested = embedded(nested);
  assert.throws(() => inspectCredentialLiterals('fixture.js', nested), /source nesting limit exceeded/);
  console.log(`Credential scanner self-test: ${allowed.length} allowed, ${rejected.length} rejected, malformed JSON rejected, and 2 fail-closed budget fixtures passed`);
}

function inspectImports(file, content, directory) {
  // TypeScript is verification tooling, loaded from the developer environment.
  // Only the installed package's imports are inspected here. Its declarations
  // must not rely on accidental ancestor devDependencies.
  const ts = hostRequire(join(root, 'node_modules', 'typescript'));
  const builtins = new Set(builtinModules.flatMap(name => [name, `node:${name}`]));
  const inspect = specifier => {
    if (builtins.has(specifier)) return;
    if (file === 'examples/provision-desktop.ts' && specifier === packageName) {
      const resolved = createRequire(join(directory, file)).resolve(specifier);
      assert.equal(resolved, join(directory, 'dist/index.js'), 'Example self-import must resolve to this installed SDK');
      return;
    }
    assert(specifier.startsWith('./') || specifier.startsWith('../'), `Unbundled third-party import in ${file}`);
    const target = resolve(directory, dirname(file), specifier);
    assert(target.startsWith(`${directory}${sep}`), `Import escapes installed package in ${file}`);
  };
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
  const visit = node => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier
      && ts.isStringLiteral(node.moduleSpecifier)) inspect(node.moduleSpecifier.text);
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)
      && ts.isStringLiteral(node.argument.literal)) inspect(node.argument.literal.text);
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)
      && node.moduleReference.expression && ts.isStringLiteral(node.moduleReference.expression)) inspect(node.moduleReference.expression.text);
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || ts.isIdentifier(node.expression) && node.expression.text === 'require')
      && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) inspect(node.arguments[0].text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  for (const reference of source.typeReferenceDirectives) assert.equal(reference.fileName, 'node', `External declaration reference in ${file}`);
}

function run(label, executable, args, options = {}) {
  const result = spawnSync(executable, args, {
    cwd: root, encoding: 'utf8', timeout: 60_000, maxBuffer: 4 * 1024 * 1024, ...options,
  });
  if (result.error || result.status !== 0) {
    // Never dump an npm log or a source map; error text is bounded and contains
    // no credentials because this verifier uses synthetic, local fixtures.
    const detail = result.error?.message ?? (result.stderr || result.stdout || '').trim().slice(0, 2000);
    throw new Error(`${label} failed (exit ${result.status ?? 'n/a'}): ${detail}`);
  }
  checks.push({ name: label, status: 'passed' });
  console.log(`${label}: passed`);
  return result.stdout;
}

function walk(directory, prefix = '') {
  return readdirSync(directory).flatMap(name => {
    const file = join(directory, name);
    const portable = prefix ? `${prefix}/${name}` : name;
    const metadata = lstatSync(file);
    assert.equal(metadata.isSymbolicLink(), false, `Unexpected symlink: ${portable}`);
    return metadata.isDirectory() ? walk(file, portable) : [portable];
  }).sort();
}

function documentedExample(markdown, section, languages) {
  const escaped = section.replaceAll('.', '\\.');
  const heading = new RegExp(`^### ${escaped} [^\\n]+$`, 'm').exec(markdown);
  assert(heading, `API document section ${section} is missing`);
  const remaining = markdown.slice(heading.index + heading[0].length);
  const nextHeading = remaining.search(/\n#{2,3} /);
  const content = nextHeading < 0 ? remaining : remaining.slice(0, nextHeading);
  const blocks = [...content.matchAll(/^```([^\r\n]*)\r?\n([\s\S]*?)\r?\n```\s*$/gm)];
  const example = blocks.find(block => languages.includes(block[1]));
  assert(example, `API document section ${section} has no expected fenced example`);
  return example[2] + '\n';
}

function inspectPackage(directory, expected) {
  const files = walk(directory);
  const required = [
    'package.json', 'README.md', ...publicDocumentation, 'examples/provision-desktop.ts', 'dist-browser/index.mjs',
    ...['js', 'mjs', 'd.ts', 'd.mts', 'js.map', 'mjs.map'].map(extension => `dist/index.${extension}`),
  ];
  for (const file of required) assert(files.includes(file), `Package is missing ${file}`);
  for (const file of files) {
    assert(publicDocumentation.includes(file) || ['examples/provision-desktop.ts','dist-browser/index.mjs','dist-browser/index.mjs.map'].includes(file) || /^(?:package\.json|README(?:\.[^/]+)?|LICENSE(?:\.[^/]+)?|dist\/index\.(?:js|mjs|d\.ts|d\.mts)(?:\.map)?)$/i.test(file),
      `Unexpected file in package: ${file}`);
    assert(!/(?:^|\/)(?:\.env(?:\..*)?|\.npmrc|\.git|node_modules|artifacts|tests?|\.ag-message-artifacts)(?:\/|$)/i.test(file),
      `Private or test file in package: ${file}`);
    assert(!/\.(?:log|png|jpe?g|gif|webp|tgz|zip)$/i.test(file), `Log, screenshot, or archive in package: ${file}`);
    const content = readFileSync(join(directory, file), 'utf8');
    for (const [name, pattern] of [
      ['absolute developer path', /\/Users\/[^\s"'<>]+|\/home\/[^\s"'<>]+|[A-Za-z]:\\(?:Users|Documents)\\/],
      ['access key', /\bLTAI[A-Za-z0-9]{12,}\b/],
      ['private key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
      ['JWT', /\beyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\b/],
    ]) assert(!pattern.test(content), `${name} detected in ${file}`);
    // Keep field checks case-insensitive, but inspect syntax/decoded source
    // instead of mistaking escaped embedded JavaScript for a token literal.
    inspectCredentialLiterals(file, content);
    if (file.endsWith('.map')) {
      const map = JSON.parse(content);
      assert.equal(map.version, 3, `Invalid source map: ${file}`);
      assert(map.sources.every(source => !/^(?:\/|[A-Za-z]:[\\/])/.test(source)), `Non-portable source map: ${file}`);
    }
    if (/\.(?:js|mjs|ts|mts)$/.test(file)) inspectImports(file, content, directory);
  }
  const pkg = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
  assert.equal(pkg.name, packageName);
  assert.equal(pkg.version, expected.version);
  assert.equal(pkg.engines.node, '>=18');
  assert.deepEqual(Object.keys(pkg.exports), ['.'], 'Only the package root is public');
  assert.deepEqual(pkg.exports, expected.exports);
  for (const field of ['main', 'module', 'types']) assert.equal(pkg[field], expected[field]);
  assert.equal(Object.keys(pkg.dependencies ?? {}).length, 0, 'Offline package must have no runtime dependencies');
  assert.equal(Object.keys(pkg.optionalDependencies ?? {}).length, 0, 'Offline package must have no optional dependencies');
  checks.push({ name: 'Package allowlist, credentials, paths, source maps, and metadata', status: 'passed' });
  checks.push({ name: 'Published JavaScript and declaration literal imports stay in the package or use Node builtins', status: 'passed' });
  console.log('Package content inspection: passed');
  return files;
}

const networkGuard = `
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const tls = require('node:tls');
const { syncBuiltinESMExports } = require('node:module');
let networkAttempts = 0;
const forbidden = () => { networkAttempts++; throw new Error('Unexpected network access'); };
globalThis.fetch = forbidden;
globalThis.WebSocket = class { constructor() { forbidden(); } };
for (const mod of [http, https]) { mod.request = forbidden; mod.get = forbidden; }
net.connect = forbidden;
net.createConnection = forbidden;
net.Socket.prototype.connect = forbidden;
tls.connect = forbidden;
syncBuiltinESMExports();
`;

const cjsIsolation = `
const moduleApi = require('node:module');
const pathApi = require('node:path');
const originalResolve = moduleApi.Module._resolveFilename;
moduleApi.Module._resolveFilename = function (...args) {
  const result = originalResolve.apply(this, args);
  if (pathApi.isAbsolute(result) && !result.startsWith(process.cwd() + pathApi.sep)) {
    throw new Error('Consumer import escaped its isolated directory');
  }
  return result;
};
`;

const esmIsolationLoader = `
import { fileURLToPath } from 'node:url';
import { sep } from 'node:path';
export async function resolve(specifier, context, nextResolve) {
  const result = await nextResolve(specifier, context);
  if (result.url.startsWith('node:')) return result;
  if (!result.url.startsWith('file:') || !fileURLToPath(result.url).startsWith(process.cwd() + sep)) {
    throw new Error('Consumer import escaped its isolated directory');
  }
  return result;
}
`;

const runtimeExercise = `
assert.equal(require.resolve('@wuying-team/wuying-sdk'), require('node:path').resolve('node_modules/@wuying-team/wuying-sdk/dist/index.js'), 'resolve the installed tarball, not the source checkout');
for (const name of ['Client', 'AgentManager', 'ConversationManager', 'AttachmentManager', 'WorkspaceManager', 'CreditManager',
  'RuntimeManager', 'CloudBusinessError', 'LegacyBusinessError']) {
  assert.equal(typeof sdk[name], 'function', name + ' must be exported from the root');
}
for (const name of ['LegacyAgentManager', 'LegacyConversationManager', 'SingleAgentManager', 'Session', 'LegacyMessage', 'LegacyConversationRef']) {
  assert.equal(sdk[name], undefined, name + ' is retired');
}
assert.equal(sdk.CloudBusinessError, sdk.LegacyBusinessError, 'cloud error compatibility alias');
assert.equal('CloudClient' in sdk, false);
assert.equal('getAuthCode' in sdk, false);
assert.equal(typeof sdk.BusinessError, 'function');
assert.equal(networkAttempts, 0, 'imports must not connect');
const logger = { info() {}, warn() {}, error() {}, debug() {} };
const options = { loginToken: 'fixture-token', sessionId: 'fixture-session', endUserId: 'fixture-user' };
const client = sdk.Client.create(options, { logger });
assert.equal(sdk.Client.create(options, { logger }), client, 'same credential reuses singleton');
try {
  await client.getAuthCodeCredential().waitForReady({});
  const agents = await client.buildAgentManager({});
  const conversations = await client.buildConversationManager({});
  const resources = await client.buildAttachmentManager({});
  const credit = await client.buildCreditManager({});
  const cloud = await client.buildRuntimeManager({});
  assert.equal(typeof cloud.listRuntimes, 'function');
  assert.equal(agents.listRuntimes, undefined);
  assert.equal(client.buildCloudAgentManager, undefined);
  assert.equal(sdk.CloudAgentManager, undefined);
  assert.equal(typeof agents.describeWyDrives, 'function');
  assert.equal(typeof conversations.sendMessageStream, 'function');
  assert.equal(typeof conversations.sendMessageAndWait, 'function');
  assert.equal(typeof conversations.subscribeMessages, 'function');
  assert.equal(resources.listResources, undefined);
  assert.equal(cloud.listAgentInstances, undefined);
  assert.equal(typeof agents.getAgentModelCatalog, 'function');
  assert.equal(typeof conversations.getCommandReceipt, 'function');
  assert.equal(typeof resources.listDraftAttachments, 'function');
  for (const name of ['buildLegacyAgentManager', 'buildLegacyConversationManager', 'buildSingleAgentManager', 'imClient', 'subscribeEvent', 'listSubscriptions']) {
    assert.equal(client[name], undefined, name + ' is retired');
  }
  assert.equal(typeof credit, 'object');
  assert.equal(networkAttempts, 0, 'constructing managers must not connect');
} finally { await client.close(); }
await assert.rejects(client.buildAgentManager({}), error => error.code === 'CLIENT_CLOSED');
const replacement = sdk.Client.create(options, { logger });
assert.notEqual(replacement, client, 'close releases singleton');
await replacement.close();
for (const entry of ['mindcenter', 'ag-message', 'relay', 'dist/index.js', 'dist/index.mjs']) {
  const path = '@wuying-team/wuying-sdk/' + entry;
  assert.throws(() => require(path), error => error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED');
  await assert.rejects(import(path), error => error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED');
}
assert.equal(networkAttempts, 0, 'every network API stayed unused');
`;

const typesConsumer = `
import { Client, AgentManager, ConversationManager, AttachmentManager, BusinessError,
  RuntimeManager, CloudBusinessError, LegacyBusinessError,
  type ClientOptions, type Context, type RuntimeRef, type ConversationRef,
  type CreateRequest, type SendRequest, type MessageStream, type StreamChunk, type MessageCompletion,
  type Snapshot, type Runtime, type Page, type ConversationSettings,
  type Message, type Agent, type MutationOptions, type MemberSnapshot,
  type CommandReceipt, type InputPart, type DraftRef,
} from '@wuying-team/wuying-sdk';
const login: ClientOptions = { loginToken: 'fixture-token', sessionId: 'fixture-session', endUserId: 'fixture-user', loginRegionId: 'fixture-region' };
const client = Client.create(login);
const ctx: Context = { timeout: 1000, signal: new AbortController().signal };
const runtime: RuntimeRef = { runtimeId: 'fixture-runtime' };
const conversation: ConversationRef = { ...runtime, conversationId: 'fixture-conversation' };
const settings: ConversationSettings = { permissionPreset: 'ask' };
const create: CreateRequest = { ...runtime, mode: 'single', name: 'Fixture', agentId: 'fixture-agent', config: settings };
const send: SendRequest = { ...conversation, text: 'fixture' };
async function exerciseTypes() {
  const agents: Awaited<ReturnType<Client['buildAgentManager']>> = await client.buildAgentManager(ctx);
  const conversations: Awaited<ReturnType<Client['buildConversationManager']>> = await client.buildConversationManager(ctx);
  const resources: Awaited<ReturnType<Client['buildAttachmentManager']>> = await client.buildAttachmentManager(ctx);
  const cloud: RuntimeManager = await client.buildRuntimeManager(ctx);
  const runtimes: Page<Runtime> = await cloud.listRuntimes(ctx, {limit: 20});
  void runtimes.items[0]?.runtimeId;
  if(runtimes.nextCursor) await cloud.listRuntimes(ctx, {limit:20,cursor:runtimes.nextCursor});
  await conversations.createConversation(ctx, create);
  const stream: MessageStream = conversations.sendMessageStream(ctx, send);
  const accepted = await stream.accepted;
  const chunk: StreamChunk | undefined = undefined;
  void chunk;
  void accepted.turnId;
  await stream.result;
  const completion: MessageCompletion = await conversations.sendMessageAndWait(ctx, send);
  void completion.turn.state;
  await conversations.listMessages(ctx, conversation);
  const mutation: MutationOptions = { mutationId: 'fixture-mutation' };
  await conversations.setConversationPinned(ctx, { ...conversation, pinned: true }, mutation);
  const members: Snapshot<MemberSnapshot> = await conversations.getMemberSnapshot(ctx, conversation);
  const receipt: Snapshot<CommandReceipt> = await conversations.getCommandReceipt(ctx, { ...runtime, clientCommandId: 'fixture-command' });
  const input: InputPart[] = [{ kind: 'text', text: 'fixture' }];
  const draft: DraftRef = { ...runtime, draftId: 'fixture-draft' };
  void [cloud.listRuntimes, members, receipt, input, draft];
  await client.close();
}
type PublicMessage = Message;
type CloudAgent = Agent;
void exerciseTypes;
void AgentManager;
void ConversationManager;
void AttachmentManager;
void RuntimeManager;
void CloudBusinessError;
void LegacyBusinessError;
void new BusinessError('INVALID_ARGUMENT', 'fixture');
`;

function main() {
  const expected = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert(existsSync(join(root, 'dist', 'index.js')), 'Build Node artifacts before running this verifier');
  for (const file of publicDocumentation) assert(existsSync(join(root, file)), `Public document is not ready: ${file}`);
  const artifactParent = join(root, 'artifacts');
  assert(output.startsWith(`${artifactParent}${sep}`), 'Delivery output must be inside this SDK artifacts directory');
  if (existsSync(artifactParent)) assert.equal(realpathSync(artifactParent), artifactParent, 'Artifact directory must not redirect outside this SDK');
  else mkdirSync(artifactParent);
  if (existsSync(output)) assert.equal(realpathSync(output), output, 'Delivery directory must not redirect outside this SDK');
  else mkdirSync(output);
  let tarball;
  let packMetadata;
  if (process.argv[2]) {
    tarball = realpathSync(resolve(process.argv[2]));
    assert(tarball.startsWith(`${output}/`), 'Existing tarball must be in this delivery directory');
  } else {
    const packed = run('Offline npm pack', 'npm', ['pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', output]);
    [packMetadata] = JSON.parse(packed);
    assert(packMetadata?.filename && !packMetadata.filename.includes('/'), 'Unexpected npm pack filename');
    tarball = join(output, packMetadata.filename);
  }
  assert(existsSync(tarball), 'npm tarball is missing');
  const work = mkdtempSync(join(output, '.offline-consumer-'));
  assert(realpathSync(work).startsWith(`${realpathSync(output)}/.offline-consumer-`), 'Unsafe fixture location');
  const started = new Date().toISOString();
  try {
    const archive = run('Tarball file listing', 'tar', ['-tzf', tarball]);
    const archiveFiles = archive.trim().split('\n').filter(file => !file.endsWith('/'));
    assert(archiveFiles.length > 0 && archiveFiles.every(file => file.startsWith('package/') && !file.includes('/../')),
      'Tarball contains an unsafe path');
    writeFileSync(join(work, 'package.json'), JSON.stringify({ name: 'wuying-offline-consumer', version: '0.0.0', private: true }, null, 2) + '\n');
    const installEnv = { ...process.env, npm_config_offline: 'true', npm_config_cache: join(work, 'empty-npm-cache'),
      npm_config_registry: 'http://127.0.0.1:9', npm_config_update_notifier: 'false' };
    run('Fresh offline npm install with empty cache', 'npm', [
      'install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--omit=dev', '--package-lock=false', tarball,
    ], { cwd: work, env: installEnv });
    const installed = join(work, 'node_modules', '@aliyun', 'wuying-sdk');
    for (const extension of ['d.ts', 'd.mts']) {
      const declarations = readFileSync(join(installed, 'dist', 'index.' + extension), 'utf8');
      assert.doesNotMatch(declarations, /\bgetIMCredentials\s*\(/, 'IM credential preflight is internal');
      assert.doesNotMatch(declarations, /\b(?:setChannelGroupModel|SetChannelGroupModelRequest|SetChannelGroupModelResult|getAgentInstanceModelConfig|buildModelManager|ModelManager|GetModelConfigRequest|ModelConfig|ModelProvider|LlmInfo|InferenceMetadata|PriceRange|PriceItem)\b/, 'old Channel Group model writes are removed');
      assert.doesNotMatch(declarations, /\b(?:class CloudClient|interface CloudClientOptions)\b/, 'POP transport is internal');
    }

    const files = inspectPackage(installed, expected);
    assert.deepEqual(archiveFiles.map(file => file.slice('package/'.length)).sort(), files, 'Installed content differs from tarball');
    const documentationHashes = Object.fromEntries(['README.md', ...publicDocumentation].map(file => {
      const digest = path => createHash('sha256').update(readFileSync(path)).digest('hex');
      const source = digest(join(root, file));
      const packaged = digest(join(installed, file));
      assert.equal(packaged, source, `Packaged ${file} differs from the frozen source`);
      return [file, source];
    }));
    checks.push({ name: 'Packaged API, migration, review documents and README exactly match frozen source', status: 'passed' });
    console.log('Packaged public documents and README hashes: passed');
    const cjs = `'use strict';\nconst assert = require('node:assert/strict');\n${cjsIsolation}\n${networkGuard}\n(async () => {\n`
      + `const sdk = require('${packageName}');\n`
      + runtimeExercise + `\n})().catch(error => { console.error(error.message); process.exitCode = 1; });\n`;
    const esm = `import assert from 'node:assert/strict';\nimport { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);\n${cjsIsolation}\n${networkGuard}\n`
      + `const sdk = await import('${packageName}');\n`
      + runtimeExercise;
    writeFileSync(join(work, 'consumer.cjs'), cjs);
    writeFileSync(join(work, 'consumer.mjs'), esm);
    writeFileSync(join(work, 'isolation-loader.mjs'), esmIsolationLoader);
    run('Installed CJS exports and offline lifecycle', process.execPath, ['consumer.cjs'], { cwd: work });
    run('Installed ESM exports and offline lifecycle', process.execPath, ['--loader', './isolation-loader.mjs', 'consumer.mjs'], { cwd: work });

    const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
    assert(existsSync(tsc), 'Local TypeScript compiler is required; no automatic install is performed');
    const typeVersion = JSON.parse(readFileSync(join(root, 'node_modules', 'typescript', 'package.json'), 'utf8')).version;
    const typeRoots = join(root, 'node_modules', '@types');
    const compilerBase = { noEmit: true, strict: true, skipLibCheck: false, target: 'ES2022',
      lib: ['ES2022', 'DOM'], types: ['node'], typeRoots: [typeRoots] };
    for (const [label, extension, module, moduleResolution] of [
      ['TypeScript CommonJS consumer', 'cts', 'NodeNext', 'NodeNext'],
      ['TypeScript ESM consumer', 'mts', 'NodeNext', 'NodeNext'],
      ['TypeScript bundler consumer', 'ts', 'ESNext', 'Bundler'],
    ]) {
      const file = `consumer.${extension}`;
      writeFileSync(join(work, file), typesConsumer);
      const config = `tsconfig.${extension}.json`;
      writeFileSync(join(work, config), JSON.stringify({ compilerOptions: { ...compilerBase, module, moduleResolution }, files: [file] }, null, 2) + '\n');
      run(label, process.execPath, [tsc, '--project', config], { cwd: work });
    }
    // Package imports currently use .d.ts for both formats. Also validate the
    // generated .d.mts files via direct relative build-artifact references.
    writeFileSync(join(work, 'declarations.mts'), typesConsumer.replaceAll(`'${packageName}'`, "'./node_modules/@wuying-team/wuying-sdk/dist/index.mjs'"));
    writeFileSync(join(work, 'tsconfig.declarations.json'), JSON.stringify({ compilerOptions: { ...compilerBase, module: 'NodeNext', moduleResolution: 'NodeNext' }, files: ['declarations.mts'] }, null, 2) + '\n');
    run('Generated ESM .d.mts declarations', process.execPath, [tsc, '--project', 'tsconfig.declarations.json'], { cwd: work });
    // 流式指南必须随包交付，示例只通过已安装的公开根入口编译，不能依赖仓库内部路径。
    const streamGuide = readFileSync(join(installed, streamDocumentation), 'utf8');
    const streamExamples = [...streamGuide.matchAll(/^```ts\r?\n([\s\S]*?)\r?\n```/gm)];
    assert(streamExamples.length >= 2, 'Stream guide must include initialization and event examples');
    const streamFiles = streamExamples.map((match, index) => {
      const file = `stream-example-${index}.mts`;
      writeFileSync(join(work, file), match[1] + '\n');
      return file;
    });
    writeFileSync(join(work, 'tsconfig.stream-examples.json'), JSON.stringify({
      compilerOptions: { ...compilerBase, module: 'NodeNext', moduleResolution: 'NodeNext' }, files: streamFiles,
    }, null, 2) + '\n');
    run('Installed stream guide TypeScript examples', process.execPath, [tsc, '--project', 'tsconfig.stream-examples.json'], { cwd: work });
    // 升级指南随包交付，示例必须通过已安装的唯一公开根入口编译。
    const upgradeGuide = readFileSync(join(installed, upgradeDocumentation), 'utf8');
    const upgradeExamples = [...upgradeGuide.matchAll(/^```ts\r?\n([\s\S]*?)\r?\n```/gm)];
    assert(upgradeExamples.length > 0, 'Upgrade guide must include a public entry example');
    const upgradeFiles = upgradeExamples.map((match, index) => {
      const file = `upgrade-example-${index}.mts`;
      writeFileSync(join(work, file), match[1] + '\n');
      return file;
    });
    writeFileSync(join(work, 'tsconfig.upgrade-examples.json'), JSON.stringify({
      compilerOptions: { ...compilerBase, module: 'NodeNext', moduleResolution: 'NodeNext' }, files: upgradeFiles,
    }, null, 2) + '\n');
    run('Installed upgrade guide TypeScript examples', process.execPath, [tsc, '--project', 'tsconfig.upgrade-examples.json'], { cwd: work });
    const markdown = readFileSync(join(installed, documentation), 'utf8');
    const conversationExample = documentedExample(markdown, '12.1', ['ts', 'typescript']);
    assert(conversationExample.includes('export async function runConversation'), 'Conversation example changed unexpectedly');
    writeFileSync(join(work, 'documented-conversation.mts'), conversationExample);
    writeFileSync(join(work, 'tsconfig.documented.json'), JSON.stringify({ compilerOptions: { ...compilerBase,
      module: 'NodeNext', moduleResolution: 'NodeNext' }, files: ['documented-conversation.mts'] }, null, 2) + '\n');
    run('Installed API document complete conversation example typecheck', process.execPath,
      [tsc, '--project', 'tsconfig.documented.json'], { cwd: work });
    writeFileSync(join(work, 'documented-cloud-http.mjs'), documentedExample(markdown, '12.2', ['js', 'javascript', 'mjs']));
    run('Installed API document complete Node HTTP example syntax only', process.execPath,
      ['--check', 'documented-cloud-http.mjs'], { cwd: work });
    const sha256 = createHash('sha256').update(readFileSync(tarball)).digest('hex');
    const git = args => spawnSync('git', args, { cwd: root, encoding: 'utf8' }).stdout.trim();
    const manifest = {
      schemaVersion: 1, deliveryDate: verificationDate, name: expected.name, version: expected.version,
      releaseKind: 'local-test-delivery', branch: git(['branch', '--show-current']), sourceSHA: git(['rev-parse', 'HEAD']),
      sourceState: 'The Git SHA identifies the baseline. The tarball contains the current built artifacts and public documentation, which may include uncommitted changes.',
      sourceTreeDirty: Boolean(git(['status', '--porcelain', '--untracked-files=normal', '--', 'src', 'package.json', 'tsup.config.ts', 'tsup.node.config.ts', ...publicDocumentation, 'README.md'])),
      tarball: { file: basename(tarball), bytes: statSync(tarball).size, sha256,
        ...(packMetadata ? { npmIntegrity: packMetadata.integrity, npmShasum: packMetadata.shasum } : {}) },
      packageFiles: files, documentationSha256: documentationHashes,
      startedAt: started, completedAt: new Date().toISOString(),
      verifiedWith: { node: process.version, npm: spawnSync('npm', ['--version'], { encoding: 'utf8' }).stdout.trim(),
        typescript: typeVersion, platform: process.platform, arch: process.arch },
      moduleIsolation: 'CJS resolver and ESM loader reject evaluated consumer imports outside its fresh directory; static literal import checks reject third-party dependencies, including declaration imports. Computed runtime imports that are not exercised are not fully validated. TypeScript and @types/node are provided only as verification tooling.',
      hostGlobals: { indexedDB: typeof globalThis.indexedDB, webSocket: typeof globalThis.WebSocket,
        cryptoRandomUUID: typeof globalThis.crypto?.randomUUID, cryptoSubtle: typeof globalThis.crypto?.subtle,
        structuredClone: typeof globalThis.structuredClone },
      declaredNodeEngine: expected.engines.node, buildTarget: 'node18', runtimeDependencies: [],
      ...(existsSync(join(output, 'repository-validation.json'))
        ? { repositoryValidation: JSON.parse(readFileSync(join(output, 'repository-validation.json'), 'utf8')) } : {}),
      checks, network: { liveServiceRequests: 0, modelRequests: 0, consumerNetworkAttempts: 0, install: 'offline, fresh empty npm cache' },
      limitations: [
        'Only the recorded Node.js runtime was executed. Other Node versions are not covered by this verification run.',
        'Root imports, credential lifecycle, manager construction, cloud error aliases, retired API absence, rejected subpaths, and package/type resolution were verified offline; this package verifier does not execute live business workflows.',
        'Agent and Conversation synchronization, local replica queries, and subscriptions require a working globalThis.indexedDB. Node.js does not provide IndexedDB by default. Runtime directory and independent cloud HTTP APIs do not require this database.',
        'V3 context and replica operations require globalThis.crypto.randomUUID and structuredClone; conversation writes and attachment digests also use globalThis.crypto.subtle. Older Node runtimes must supply the required Web APIs.',
        'Internal AG message transport requires IndexedDB and WebSocket; public Client integration uses globals and has no storage or socket factory option.',
        'Only the package root is exported. /mindcenter, /ag-message, /relay and package dist subpaths are not public imports.',
        'Optional loginRegionId is forwarded to ConsumerUserGetExtToken for IM credentials, ListAgentInstances for the authorized Runtime directory, and RuntimeData queries. RuntimeData already forwarded this field; this change does not add it to GetStsToken or RefreshLoginToken. It identifies the login service region, not the target Runtime region; omitted input remains omitted.',
        'Package version is unchanged at 1.0.0. This tarball is for local testing and was not published to npm.',
      ],
    };
    writeFileSync(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    writeFileSync(join(output, 'SHA256SUMS'), `${sha256}  ${basename(tarball)}\n`);
    console.log(`Delivery manifest: ${relative(root, join(output, 'manifest.json'))}`);
    console.log(`SHA-256: ${sha256}`);
  } finally {
    // This is the exact mkdtemp-created, task-only consumer directory.
    rmSync(work, { recursive: true, force: true });
  }
}

try { if (process.argv[2] === '--self-test') credentialScannerSelfTest(); else main(); }
catch (error) { console.error(error.message); process.exitCode = 1; }
