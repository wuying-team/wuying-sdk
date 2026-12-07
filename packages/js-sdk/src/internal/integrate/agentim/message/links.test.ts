/**
 * Dual-link independence and periodic reconciliation tests: the control relay
 * never gates the group message link, a lost list event falls back to local
 * state and is repaired by the reconcile pass.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { AgMessageClient } from './client';
import { FakeAgmsgServer } from './testing/fake-agmsg-server';
import { createFakeIndexedDb } from './testing/fake-indexeddb';
import { GROUP_A, group, makeHarness, waitFor, type Harness } from './testing/test-harness';

const clients: AgMessageClient[] = [];

function harness(server: FakeAgmsgServer, options = {}): Harness {
  const built = makeHarness(server, createFakeIndexedDb(), options);
  clients.push(built.client);
  return built;
}

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
});

describe('dual-link independence', () => {
  it('authorizes a complete device list before replacing it and emits only changed relay states', async () => {
    const server = new FakeAgmsgServer({
      presenceOwners: { 'ai-a': 'u1', 'ai-b': 'u1', 'ai-other': 'someone-else' },
      presenceStates: { 'ai-a': 'online', 'ai-b': 'offline' },
    });
    const built = harness(server);
    await built.client.connect();
    const events: string[] = [];
    const unsubscribe = built.client.onDevicePresence(item => events.push(`${item.userId}:${item.state}`));
    expect(await built.client.updateDevices(['ai-a', 'ai-b'])).toMatchObject([
      { userId: 'ai-a', state: 'online' }, { userId: 'ai-b', state: 'offline' },
    ]);
    expect(events).toEqual(['ai-a:online', 'ai-b:offline']);
    await expect(built.client.updateDevices(['ai-a', 'ai-other'])).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(events).toEqual(['ai-a:online', 'ai-b:offline']);
    expect(await built.client.getDevicePresence('ai-a')).toMatchObject({ userId: 'ai-a', state: 'online' });
    await expect(built.client.getDevicePresence('ai-other')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    server.options.presenceStates!['ai-b'] = 'online';
    await built.client.updateDevices(['ai-a', 'ai-b']);
    expect(events).toEqual(['ai-a:online', 'ai-b:offline', 'ai-b:online']);
    await built.client.updateDevices(['ai-a']);
    server.options.presenceStates!['ai-b'] = 'offline';
    await built.client.updateDevices(['ai-a']);
    expect(events).toEqual(['ai-a:online', 'ai-b:offline', 'ai-b:online']);
    expect(await built.client.updateDevices([])).toEqual([]);
    await expect(built.client.updateDevices(['ai-a', 'ai-a'])).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    unsubscribe();
  });

  it('marks monitored devices unknown when the control relay disconnects', async () => {
    const server = new FakeAgmsgServer({ presenceOwners: { 'ai-a': 'u1' }, presenceStates: { 'ai-a': 'online' } });
    const built = harness(server);
    await built.client.connect();
    const events: string[] = [];
    built.client.onDevicePresence(item => events.push(item.state));
    await built.client.updateDevices(['ai-a']);
    server.latestControl.drop();
    await waitFor(() => events.includes('unknown'), 'device state becomes unknown');
    expect(events.slice(0, 2)).toEqual(['online', 'unknown']);
  });

  it('revokes the monitored list after the server detects an owner rebind', async () => {
    const server = new FakeAgmsgServer({ presenceOwners: { 'ai-a': 'u1' }, presenceStates: { 'ai-a': 'online' } });
    const built = harness(server);
    await built.client.connect();
    const events: string[] = [];
    built.client.onDevicePresence(item => events.push(item.state));
    await built.client.updateDevices(['ai-a']);
    server.options.presenceOwners!['ai-a'] = 'someone-else';
    await (built.client as unknown as { pollDevicePresence(): Promise<void> }).pollDevicePresence();
    expect(events).toEqual(['online', 'unknown']);
    await expect(built.client.getDevicePresence('ai-a')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('rechecks before a new listener can treat an old cached online state as current', async () => {
    const server = new FakeAgmsgServer({ presenceOwners: { 'ai-a': 'u1' }, presenceStates: { 'ai-a': 'online' } });
    const built = harness(server);
    await built.client.connect();
    await built.client.updateDevices(['ai-a']);
    const first: string[] = [];
    const stop = built.client.onDevicePresence(item => first.push(item.state));
    await waitFor(() => first.includes('online'), 'fresh initial online');
    expect(first[0]).toBe('unknown');
    stop();
    server.options.presenceStates!['ai-a'] = 'offline';
    const second: string[] = [];
    built.client.onDevicePresence(item => second.push(item.state));
    await waitFor(() => second.includes('offline'), 'fresh offline after resubscribe');
    expect(second[0]).toBe('unknown');
  });

  it('uses one public client and one relay connection for control send', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')] });
    const built = harness(server);
    await built.client.connect();
    const receipt = await built.client.relaySend({ targetUserId: 'agi-target', data: { action: 'create' } });
    expect(receipt.requestId).toBeTruthy();
    expect(server.connections.filter((connection) => connection.dialect === 'relay')).toHaveLength(1);
    expect(server.latestControl.clientInstanceId).toBe(built.client.clientInstanceId);
  });

  it('reaches group ready while the control relay never comes up', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')], failControlRelay: true });
    const built = harness(server);
    await built.client.connect();
    expect(built.client.linkState('group_message')).toBe('ready');
    await waitFor(() => built.client.linkState('control_relay') === 'degraded', 'control degraded');
    expect(built.client.linkState('control_relay')).not.toBe('ready');
    expect(built.statuses.some((status) => status.link === 'control_relay' && status.state === 'ready')).toBe(false);
  });

  it('lets the control relay become ready while the group handshake fails', async () => {
    const server = new FakeAgmsgServer({ suppressGroupWelcome: true });
    const built = harness(server, { timing: { helloWaitMs: 40 } });
    await expect(built.client.connect()).rejects.toBeInstanceOf(Error);
    await waitFor(() => built.client.linkState('control_relay') === 'ready', 'control ready');
    expect(built.client.linkState('group_message')).not.toBe('ready');
    // The failed group link keeps retrying in the background.
    await waitFor(() => server.connections.filter((connection) => connection.dialect === 'agmsg').length >= 2,
      'group link retried');
  });
});

describe('visible-group reconciliation', () => {
  it('does not claim full initial sync after a lost list event and retries periodically', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')], suppressListResult: true });
    const built = harness(server);
    const connecting = built.client.connect();
    await waitFor(() => built.errors.some((error) => /refresh|call reply/.test(error.message)), 'list timeout');
    expect(built.client.linkState('group_message')).not.toBe('ready');
    expect(await built.client.listGroups()).toEqual([]);
    expect(built.errors.some((error) => /refresh|call reply/.test(error.message))).toBe(true);

    server.options.suppressListResult = false;
    await connecting;
    await waitFor(async () => (await built.client.listGroups()).length === 1, 'reconcile repairs the list', 5000);
    const visible = await built.client.listGroups();
    expect(visible[0]).toMatchObject({ groupId: GROUP_A, status: 'ready', localState: 'ok' });
  });

  it('serves getGroup from local state while offline after a successful sync', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')] });
    // A long reconnect delay keeps the link down while the fallback is checked.
    const built = harness(server, { timing: { reconnectInitialBackoffMs: 60000, reconnectMaxBackoffMs: 60000 } });
    await built.client.connect();
    await built.client.listGroups();
    server.latestAgmsg.drop();
    await waitFor(() => built.client.linkState('group_message') !== 'ready', 'link degraded');
    const found = await built.client.getGroup({ groupId: GROUP_A });
    expect(found?.groupId).toBe(GROUP_A);
    expect(await built.client.getGroup({ groupId: 'agv_missing' })).toBeNull();
  });
});
