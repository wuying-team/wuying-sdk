import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import type { Interaction, PendingConversationInteraction } from '@aliyun/wuying-sdk';
import { nativeInteractionRequest } from './native-interactions';
import { decodeForDisplay } from '../../.cache/shell/src/lib/display-text';

const permission = (ids = ['allow-once', 'allow-session', 'allow-persistent', 'deny']): Interaction => ({
  runtimeId: 'runtime', conversationId: 'root', ownerConversationId: 'child', turnId: 'turn', agentId: 'worker',
  interactionId: 'request', state: 'pending', revision: '1', writeVersion: 'owner-version', deliveryState: 'delivered',
  kind: 'permission', title: 'exec_command', options: ids.map(optionId => ({ optionId, label: optionId })),
});
const detail = (extra = {}): PendingConversationInteraction => ({ id: 'request', conversationId: 'child', turnId: 'turn', interactionType: 'approval',
  title: 'exec_command', permission: 'exec_command', command: 'Write-Output FIXTURE',
  approvalArguments: { cmd: 'Write-Output FIXTURE' }, approvalAccesses: [{ cwd: 'C:/fixture', path: 'C:/fixture/test.txt' }],
  approvalSessionScope: { en: 'Same command and actual directory', zh: '相同命令与实际目录' },
  metadata: { privateGrant: 'not-for-rendering' }, ...extra });

// Execute the actual pinned reader functions, without importing stores or Host
// side effects. No rewritten renderer or duplicated localization logic.
function originalReaders() {
  const source = readFileSync(new URL('../../.cache/shell/src/lib/chat-interactions.ts', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('original.ts', source, ts.ScriptTarget.Latest, true);
  const body = ast.statements.filter(n => ts.isFunctionDeclaration(n) || ts.isVariableStatement(n)).map(n => n.getText(ast)).join('\n');
  const js = ts.transpileModule(body, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const module = { exports: {} as Record<string, (...args: any[]) => any> };
  new Function('module', 'exports', 'decodeForDisplay', js)(module, module.exports, decodeForDisplay); return module.exports;
}

describe('desktop permission display contract', () => {
  it('uses original localized labels, duration hints and reusable scope with identical offered IDs', () => {
    const request = nativeInteractionRequest(permission(), detail()), original = originalReaders();
    expect(request.title).toBe('exec_command: Write-Output FIXTURE');
    expect(request.context).toMatchObject({ command: 'Write-Output FIXTURE', cwd: 'C:/fixture', filePath: 'C:/fixture/test.txt',
      extra: { approvalArguments: { cmd: 'Write-Output FIXTURE' }, approvalAccesses: [{ cwd: 'C:/fixture', path: 'C:/fixture/test.txt' }] } });
    expect(request.options.map(o => o.id)).toEqual(['allow-once', 'allow-session', 'allow-persistent', 'deny']);
    expect(request.options.map(o => original.interactionOptionLabel(o, (key: string) => key))).toEqual([
      'conversation.permissionAllowOnce', 'conversation.permissionAllowForSession', 'conversation.permissionAllowPersistently', 'conversation.permissionRejectOnce']);
    expect(original.interactionOptionDescription(request.options[1], (key: string) => key)).toBe('conversation.permissionAllowForSessionHint');
    expect(original.permissionSessionScopeDescription(request.context.extra, 'zh-CN')).toBe('相同命令与实际目录');
    expect(original.visibleContextExtra(request.context.extra)).toBeNull();
    const rows=original.contextRows(request.context,(key:string)=>key,true,'zh-CN');
    expect(rows.map((row:{label:string})=>row.label)).toEqual(expect.arrayContaining(['conversation.permissionArguments','conversation.permissionAccesses','conversation.permissionReusableScope']));
    // The unchanged PendingInteractionPanel shows its Details button exactly
    // when this actual reader returns rows. Exercise that gate, not just labels.
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(request)).not.toMatch(/sdkInteraction|owner-version|privateGrant/);
  });
  it('derives display from the permission subrequest and never its parent execution', () => {
    const request = nativeInteractionRequest(permission(), detail({ command: undefined, approvalArguments: undefined, approvalAccesses: undefined,
      approvalSessionScope: undefined, approvalReview: { decision: 'ask' }, permission: 'other', title: 'other', approvalRequest: {
        intent: { toolName: 'exec_command', arguments: { tool: { title: 'exec_command', rawInput: { cmd: 'Write-Output CHILD', cwd: 'C:/child' } },
          execution: { tool: { title: 'Parent tool', rawInput: { cmd: 'PARENT COMMAND' } } } }, accesses: [{ path: 'C:/child/test.txt' }],
          sessionScope: { description: { zh: '仅子请求范围' } } }, evaluation: { risk: 'medium', reasons: [{ code: 'outside-workspace' }] },
        cacheability: { persistent: false, reason: 'Exact scope only' }, review: { decision: 'ask' } } }));
    expect(request.title).toBe('exec_command: Write-Output CHILD');
    expect(request.context).toMatchObject({ cwd: 'C:/child', filePath: 'C:/child/test.txt', extra: { risk: 'medium', approvalReview: { decision: 'ask' }, approvalSessionScope: { zh: '仅子请求范围' } } });
  });
  it('does not add choices, replace response identities, or invent absent command metadata', () => {
    const request = nativeInteractionRequest(permission(['deny']));
    expect(request.options).toHaveLength(1); expect(request.options[0]).toMatchObject({ id: 'deny', kind: 'reject_once', isDestructive: true });
    expect(request.context.command).toBeNull(); expect(request.context.extra).toMatchObject({ rpcRequestId: 'request', runtimeConversationId: 'child' });
    expect(() => nativeInteractionRequest(permission(), detail({ conversationId: 'foreign' }))).toThrow();
  });
  it('does not replace an explicit null permission tool with a parent execution command', () => {
    const request = nativeInteractionRequest(permission(), detail({ command: undefined, approvalAccesses: undefined,
      approvalArguments: { tool: null, execution: { tool: { title: 'Parent', rawInput: { cmd: 'PARENT COMMAND' } } } } }));
    expect(request.context.command).toBeNull();
    expect(request.title).not.toContain('PARENT COMMAND');
  });
});
