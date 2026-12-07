import {describe, expect, it, vi} from 'vitest';
import {QueryClient, QueryObserver} from '@tanstack/react-query';
import {readFileSync} from 'node:fs';
import * as ts from 'typescript';
import {clearRedactedMessageDetail} from './native-message-detail-cache';

// Execute the pinned cache options and copy implementation with actual
// QueryClient/QueryObserver; only transport and current authorization are injected.
function original(client: QueryClient, load: ReturnType<typeof vi.fn>) {
  const source = ts.createSourceFile('useConversationMessageDetail.ts', readFileSync(new URL('../../.cache/shell/src/hooks/useConversationMessageDetail.ts', import.meta.url), 'utf8'), ts.ScriptTarget.ES2022, true);
  const names = ['drain', 'schedule', 'messageDetailQuery', 'messageDetailAnswer', 'isMessageDetailPartial', 'readConversationMessageAnswer'];
  const declarations = source.statements.filter(n => ts.isFunctionDeclaration(n) && names.includes(n.name?.text ?? '')
    || ts.isVariableStatement(n) && n.declarationList.declarations.some(d => ['activeReads', 'waiting'].includes(d.name.getText(source))));
  expect(declarations).toHaveLength(names.length + 2);
  const body = ts.transpileModule(declarations.map(n => n.getText(source).replace(/^export /, '')).join('\n'), {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  const scope = {key: 'unchanged-auth-history-scope', group: false, allowStaleRead: false, removed: false};
  return new Function('queryClient', 'loadConversationMessageDetail', 'assertConversationRecoveryScope', 'captureMessageDetailScope',
    'conversationReadProjection', 'hasVisibleAssistantContent', body + ';return {options:()=>messageDetailQuery(captureMessageDetailScope(),"cid","mid",3),copy:()=>readConversationMessageAnswer("cid","mid",3)};')
    (client, load, () => {}, () => scope, () => false, () => true) as {options(): any; copy(): Promise<unknown>};
}
const old = {chatItems: [{kind: 'assistant_message', id: 'answer', content: [{type: 'text', text: 'Earlier answer'}]},
  {kind: 'artifact', id: 'display-file', artifact: {content: '/owner/Welcome.java'}}]};
const safe = {chatItems: []};

describe('exact original detail-cache clearing on owner message redaction', () => {
  it('clears mounted body/file data immediately, refetches safely and makes original copy reject', async () => {
    const client = new QueryClient(), load = vi.fn().mockResolvedValueOnce(old).mockResolvedValue(safe), api = original(client, load);
    const observer = new QueryObserver(client, api.options()), seen: unknown[] = [];
    const stop = observer.subscribe(value => seen.push(value.data));
    try {
      await vi.waitFor(() => expect(observer.getCurrentResult().data).toEqual({record: old, skipDetailBound: false}));
      const otherKey = ['conversation-message-detail', 'other-scope', 'other-cid', 'mid', 3];
      client.setQueryData(otherKey, {record: old});
      clearRedactedMessageDetail('cid', 'mid', client);
      expect(observer.getCurrentResult().data).toBeUndefined();
      await vi.waitFor(() => expect(observer.getCurrentResult().data).toEqual({record: safe, skipDetailBound: false}));
      await expect(api.copy()).rejects.toThrow('Message answer unavailable');
      expect(load).toHaveBeenCalledTimes(2);
      clearRedactedMessageDetail('cid', 'mid', client);
      expect(load).toHaveBeenCalledTimes(2);
      expect(client.getQueryData(otherKey)).toEqual({record: old});
      expect(seen).toContain(undefined);
    } finally {stop(); client.clear();}
  });
  it('cancels an old in-flight original detail read so late text/file data cannot repopulate the cache', async () => {
    let finish!: (value: unknown) => void;
    const pending = new Promise(resolve => {finish = resolve;}), client = new QueryClient();
    const load = vi.fn().mockReturnValueOnce(pending).mockResolvedValue(safe), api = original(client, load);
    const observer = new QueryObserver(client, api.options()), stop = observer.subscribe(() => {});
    try {
      await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
      clearRedactedMessageDetail('cid', 'mid', client);
      await vi.waitFor(() => expect(observer.getCurrentResult().data).toEqual({record: safe, skipDetailBound: false}));
      finish(old); await new Promise(resolve => setTimeout(resolve, 10));
      expect(observer.getCurrentResult().data).toEqual({record: safe, skipDetailBound: false});
      await expect(api.copy()).rejects.toThrow('Message answer unavailable');
      expect(load).toHaveBeenCalledTimes(2);
    } finally {finish(old); stop(); client.clear();}
  });
  it('invalidates an unmounted fresh cache hit before the original copy may reuse it', async () => {
    const client = new QueryClient(), load = vi.fn().mockResolvedValueOnce(old).mockResolvedValue(safe), api = original(client, load);
    try {
      await client.fetchQuery(api.options());
      clearRedactedMessageDetail('cid', 'mid', client);
      await expect(api.copy()).rejects.toThrow('Message answer unavailable');
      expect(load).toHaveBeenCalledTimes(2);
    } finally {client.clear();}
  });
});
