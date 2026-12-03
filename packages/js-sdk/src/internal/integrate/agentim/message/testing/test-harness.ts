/**
 * Shared test harness for the ag-message client tests.
 *
 * This file is test support, not shipped code.
 */

import { AgMessageClient } from '../client';
import type { AgMessageError } from '../errors';
import type { AgMessageLinkStatus } from '../types';
import { IndexedDbAgMessageStore } from '../store';
import { resolveGatewayUrls } from '../transport/websocket';
import { createFakeIndexedDb, type FakeIndexedDb } from './fake-indexeddb';
import { FakeAgmsgServer } from './fake-agmsg-server';

export interface HarnessOptions {
  clientId?: string;
  userId?: string;
  timing?: Record<string, number>;
  initialSync?: { readyGroupLimit?: number; waitForAllGroups?: boolean };
  directory?: { reconcileIntervalMs?: number };
  streaming?: boolean;
}

export interface Harness {
  client: AgMessageClient;
  server: FakeAgmsgServer;
  fake: FakeIndexedDb;
  store: IndexedDbAgMessageStore;
  errors: AgMessageError[];
  statuses: AgMessageLinkStatus[];
}

export function makeHarness(
  server: FakeAgmsgServer,
  fake: FakeIndexedDb = createFakeIndexedDb(),
  options: HarnessOptions = {},
): Harness {
  const errors: AgMessageError[] = [];
  const statuses: AgMessageLinkStatus[] = [];
  const userId = options.userId ?? 'u1';
  let counter = 0;
  const client = new AgMessageClient({
    gateway: 'wss://gateway.test',
    clientId: options.clientId,
    credentials: async () => ({ token: `token-for-${userId}` }),
  // 旧用例显式保持全量等待；最近群用例传自己的策略，生产SDK默认仍为最近10群。
  initialSync: options.initialSync ?? { waitForAllGroups: true },
    directory: options.directory,
    streaming: options.streaming === true,
    advanced: {
      webSocketFactory: server.factory,
      indexedDBFactory: fake.factory,
      newId: () => `id-${++counter}`,
      random: () => 0,
      timing: {
        acceptTimeoutMs: 80,
        syncTimeoutMs: 500,
        reconcileIntervalMs: 120,
        reconnectInitialBackoffMs: 5,
        reconnectMaxBackoffMs: 10,
        heartbeatMs: 60000,
        presenceLeaseMs: 120000,
        applyRetryMinMs: 5,
        applyRetryMaxMs: 20,
        helloWaitMs: 200,
        ...(options.timing ?? {}),
      },
    },
  });
  client.onError((error) => errors.push(error));
  client.onStatus((status) => statuses.push(status));
  const store = new IndexedDbAgMessageStore(fake.factory, undefined, resolveGatewayUrls('wss://gateway.test', {}).groupMessageUrl);
  store.bindAuthenticatedUser(userId);
  return { client, server, fake, store, errors, statuses };
}

export async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  label = 'condition',
  timeoutMs = 3000,
): Promise<void> {
  const started = Date.now();
  for (;;) {
    if (await predicate()) return;
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

export function group(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    groupId: `agv_${id}`,
    conversationId: `conv-${id}`,
    conversationIdIm: `agc_${id}`,
    status: 'ready',
    memberRevision: 1,
    membershipGeneration: 1,
    persistedSeq: '0',
    groupName: id,
    faceURL: '',
    ...overrides,
  };
}

export const GROUP_A = 'agv_a';
export const GROUP_B = 'agv_b';
