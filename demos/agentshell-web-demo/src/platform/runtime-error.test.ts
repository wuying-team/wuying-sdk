import { readFileSync } from 'node:fs';
import * as ts from 'typescript';
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { Database } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/storage/business-database';
import { Operations } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/operations';
import { Lifetime } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/common';
import { accepted } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/service';
import { testScope } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/test-fixture';
import { adapterRuntimeError, messageAdmissionAttempted, messageAdmissionNotStarted, nativeRuntimeFailure, nativeInteractionFailure } from './runtime-error';

const source = ts.createSourceFile('dispatch.ts', readFileSync(new URL('../../.cache/shell/src/lib/conversation-turn-dispatch.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
const parser = source.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === 'parseRuntimeCommandFailure');
if (!parser) throw new Error('The original native error consumer moved');
const compiled = ts.transpileModule(parser.getText(source).replace(/^export\s+/, ''), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
const parseOriginal = new Function(`${compiled}; return parseRuntimeCommandFailure;`)();
const interactionSource = ts.createSourceFile('chat-interactions.ts', readFileSync(new URL('../../.cache/shell/src/lib/chat-interactions.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
const interactionBindings = new Set(['GATEWAY_INTERACTION_NOT_FOUND_MESSAGES', 'GATEWAY_INTERACTION_ERROR_I18N']);
const interactionCode = interactionSource.statements.filter(statement =>
  ts.isVariableStatement(statement) && statement.declarationList.declarations.some(d => interactionBindings.has(d.name.getText(interactionSource))) ||
  ts.isFunctionDeclaration(statement) && statement.name?.text === 'localizeInteractionResponseError',
).map(node => node.getText(interactionSource).replace(/^export\s+/, '')).join('\n');
const displayOriginal = new Function(`${ts.transpileModule(interactionCode, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText}; return localizeInteractionResponseError;`)();

describe('native failure consumption by the unchanged original Shell', () => {
  it('keeps structured failures parseable and readable by the original question error renderer', () => {
    const sdk = Object.assign(new Error('private provider details'), { code: 'SYNC_NOT_READY', outcome: 'unknown' });
    const failure = nativeInteractionFailure(sdk);
    expect(displayOriginal(failure, (key: string) => key)).toBe('The selected conversation is not synchronized yet.');
    expect(String(failure)).not.toBe('[object Object]');
    expect(parseOriginal(failure).code).toBe('runtime.initializing');
    expect(JSON.stringify(failure)).toBe(JSON.stringify(nativeRuntimeFailure(sdk)));
    expect(JSON.stringify(failure)).not.toContain('private provider details');
    expect(Object.keys(failure)).not.toContain('toString');
  });
  it('preserves a proven pre-dispatch failure for the original admission guard', () => {
    const local = adapterRuntimeError('SYNC_NOT_READY', 'private adapter prose', 'not_started');
    expect(parseOriginal(nativeRuntimeFailure(local))).toMatchObject({ code: 'runtime.initializing', admissionPhase: 'notSubmitted', retryable: false });
  });
  it.each(['unknown', 'confirmed', undefined])('never turns %s into proof of non-submission', outcome => {
    const result = nativeRuntimeFailure(Object.assign(new Error('private provider prose'), { code: 'TIMEOUT', outcome }));
    expect(parseOriginal(result)).not.toHaveProperty('admissionPhase');
    expect(JSON.stringify(result)).not.toContain('private provider prose');
  });
  it('does not expose unknown thrown values or make them retryable', () => {
    const result = nativeRuntimeFailure(Object.assign(new Error('private value'), { code: 'unexpected private value' }));
    expect(parseOriginal(result)).toMatchObject({ code: 'runtime.unavailable', retryable: false });
    expect(JSON.stringify(result)).not.toContain('private value');
  });
  it('preserves an existing structured native failure', () => {
    const result = { code: 'configuration.failed', message: 'Configuration conflict', detail: { reason: 'session_busy' } };
    expect(nativeRuntimeFailure(result)).toBe(result);
  });
  it('attests only that the message factory was not called without confirming an unknown configuration write', () => {
    const config = Object.assign(new Error('private configuration result'), {code: 'TIMEOUT', outcome: 'unknown'});
    const failure = messageAdmissionNotStarted(config);
    expect(failure.cause).toBe(config);
    expect(failure).toMatchObject({code: 'TIMEOUT', outcome: 'unknown'});
    expect(config.outcome).toBe('unknown');
    const native = nativeRuntimeFailure(failure);
    expect(parseOriginal(native)).toMatchObject({code: 'runtime.unavailable', admissionPhase: 'notSubmitted'});
    expect(JSON.stringify(native)).not.toContain('private configuration result');
  });
  it('allows exact message preflight proof for unknown failures while keeping prose and retry policy private', () => {
    const failure = nativeRuntimeFailure(messageAdmissionNotStarted('private thrown value'));
    expect(parseOriginal(failure)).toMatchObject({code: 'runtime.unavailable', admissionPhase: 'notSubmitted', retryable: false});
    expect(JSON.stringify(failure)).not.toContain('private thrown value');
  });
  it.each(['UNAUTHENTICATED', 'FORBIDDEN', 'CLIENT_CLOSED'])('keeps %s lifecycle failures conservative even before message admission', code => {
    const failure = messageAdmissionNotStarted(Object.assign(new Error('private lifecycle'), {code, outcome: 'unknown'}));
    expect(parseOriginal(nativeRuntimeFailure(failure))).not.toHaveProperty('admissionPhase');
  });
  it('retires older generic, message and serialized preflight evidence once the current factory is invoked', () => {
    const local = adapterRuntimeError('SYNC_NOT_READY', 'private local prose', 'not_started');
    const priorMessage = messageAdmissionNotStarted(local);
    const serialized = nativeRuntimeFailure(local);
    for (const error of [local, priorMessage, serialized]) {
      expect(parseOriginal(nativeRuntimeFailure(error))).toHaveProperty('admissionPhase', 'notSubmitted');
      expect(parseOriginal(nativeRuntimeFailure(messageAdmissionAttempted(error)))).not.toHaveProperty('admissionPhase');
    }
    expect(parseOriginal(nativeRuntimeFailure(local))).toHaveProperty('admissionPhase', 'notSubmitted');
  });
  it('lets the original queued dispatch reject a preflight failure instead of retaining an unknown admission', async () => {
    const once = source.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === 'dispatchConversationTurnOnce');
    if (!once) throw new Error('Original queued dispatch contract moved');
    const text = ts.transpileModule(once.getText(source), {compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None}}).outputText;
    class Indeterminate extends Error { constructor(readonly turnId: string, readonly reason: unknown) {super('indeterminate');} }
    const store = {conversations: [{id: 'fixture-conversation', agentId: 'fixture-agent'}], applyChatEvents: vi.fn(), updateConversationRuntime: vi.fn()};
    const send = vi.fn(), reset = vi.fn(), readback = vi.fn(), retain = vi.fn();
    const bindings = {useChatStore: {getState: () => store}, throwIfAborted() {}, assertConversationDispatchAllowed() {},
      confirmPendingPermissionPreset: async () => {}, runtimeSessionControlCapabilitiesForConversation: () => ({}), selectAgentsForConversationExecution: () => [],
      runtimeSessionControls: () => [], agentcoreSendConversationMessage: send, parseRuntimeCommandFailure: parseOriginal,
      ConversationExecutionIndeterminateError: Indeterminate, resetConversationRuntime: reset, requestConversationReadback: readback, recordConversationSubmissionOperation: vi.fn()};
    const dispatch = new Function(...Object.keys(bindings), `${text}; return dispatchConversationTurnOnce;`)(...Object.values(bindings));
    const original = Object.assign(new Error('fixture private preflight'), {code: 'SYNC_NOT_READY', outcome: 'not_started'});
    const proven = nativeRuntimeFailure(messageAdmissionNotStarted(original));
    const options = {conversationId: 'fixture-conversation', agentId: 'fixture-agent', turnId: 'fixture-turn', commandId: 'fixture-command', prepare: async () => ({content: [{type: 'text', text: 'fixture'}]})};
    send.mockRejectedValueOnce(proven);
    await expect(dispatch(options, 'fixture-lease', retain)).rejects.toBe(proven);
    expect(reset).toHaveBeenCalledWith('fixture-conversation', 'fixture-turn');
    expect(readback).toHaveBeenCalledWith('fixture-conversation');
    expect(retain).not.toHaveBeenCalled();
    // The exact same underlying error after the factory cutoff must retain an
    // unknown reservation rather than becoming eligible for message replay.
    send.mockRejectedValueOnce(nativeRuntimeFailure(messageAdmissionAttempted(original)));
    await expect(dispatch(options, 'fixture-lease', retain)).rejects.toBeInstanceOf(Indeterminate);
    expect(send).toHaveBeenCalledTimes(2);
  });
  it.each(['UNAUTHENTICATED', 'FORBIDDEN', 'CLIENT_CLOSED'])('treats a late %s lifecycle fence conservatively', code => {
    const sdk = Object.assign(new Error('lifecycle fence'), { code, outcome: 'not_started' });
    expect(parseOriginal(nativeRuntimeFailure(sdk))).not.toHaveProperty('admissionPhase');
  });
  it.each(['INVALID_ARGUMENT', 'STORAGE_UNAVAILABLE', 'PROTOCOL_ERROR', 'SYNC_NOT_READY'])('does not trust the default outcome of an SDK %s error', code => {
    const sdk = Object.assign(new Error('failure after an SDK mutation was invoked'), { code, outcome: 'not_started' });
    expect(parseOriginal(nativeRuntimeFailure(sdk))).not.toHaveProperty('admissionPhase');
  });
  it('does not turn a malformed successful SDK mutation receipt into proof of non-submission', async () => {
    const life = new Lifetime(), database = new Database(new IDBFactory(), crypto.randomUUID());
    const port = { execute: vi.fn(async () => ({ state: 'succeeded' as const,
      result: { runtimeId: 'runtime', conversationId: 'conversation', turnId: 'accepted-turn', clientMessageId: 'accepted-client' } })),
    query: vi.fn(async () => ({ state: 'unknown' as const })) };
    const operations = new Operations(database, port, life);
    try {
      let failure: unknown;
      try { await operations.run({}, testScope, 'message.send', { conversationId: 'conversation', text: 'offline fixture' }, accepted); }
      catch (error) { failure = error; }
      expect(port.execute).toHaveBeenCalledTimes(1);
      expect(failure).toMatchObject({ code: 'INVALID_ARGUMENT', outcome: 'not_started' });
      expect(parseOriginal(nativeRuntimeFailure(failure))).not.toHaveProperty('admissionPhase');
    } finally { life.close(); await database.close(); }
  });
});
