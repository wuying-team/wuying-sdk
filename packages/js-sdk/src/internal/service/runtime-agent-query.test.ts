import { describe, expect, it, vi } from 'vitest';
import { RuntimeDataReader, decodeRuntimeData, type RuntimeDataTransport } from '../integrate/cloudapi/runtime-data';
import { RuntimeAgentQuery } from './runtime-agent-query';
import { AuthType, PermissionLevel, type Credential } from '../../model/credential';

const envelope = (data: Record<string, unknown> = {}) => ({
  RequestId: 'request', Data: {
    RuntimeId: 'runtime', DataType: 'agent.list', SchemaVersion: '1',
    DataVersion: '9007199254740993', Payload: '[]', ...data,
  },
});
function setup() {
  let token = 'initial-token';
  const credential: Credential = {
    type: () => AuthType.LoginToken, permissionLevel: () => PermissionLevel.User,
    signRequest: async () => {}, isExpired: () => false, refresh: async () => {},
    waitForReady: vi.fn(async () => { token = 'ready-token'; }),
    getLoginToken: () => token, getSessionId: () => 'login-session', getLoginRegionId: () => 'login-region',
  };
  const transport: RuntimeDataTransport = { read: vi.fn(async () => envelope()) };
  const agents = vi.fn((payload: unknown) => {
    if (!Array.isArray(payload)) throw new Error('Fixture schema mismatch');
    return payload as string[];
  });
  const reader = new RuntimeDataReader(credential, transport);
  return { credential, transport, reader, agents, query: new RuntimeAgentQuery(reader, { agents }) };
}
describe('Runtime Agent query preparation (synthetic Payload decoder, not a published DTO)', () => {
  it('waits for login, assembles confirmed fields and preserves precision', async () => {
    const { query, transport, agents } = setup();
    expect(await query.listAgents({}, { runtimeId: 'runtime' })).toEqual({
      runtimeId: 'runtime', schemaVersion: '1', dataVersion: '9007199254740993', requestId: 'request', agents: [],
    });
    expect(transport.read).toHaveBeenCalledWith({}, {
      RuntimeId: 'runtime', DataType: 'agent.list', MaxSchemaVersion: 1,
      LoginToken: 'ready-token', SessionId: 'login-session', LoginRegionId: 'login-region',
    });
    expect(agents).toHaveBeenCalledWith([]);
  });
  it.each([
    { RuntimeId: 'other' }, { DataType: 'agent.models' }, { SchemaVersion: '2' },
    { Payload: '{broken' }, { Payload: [] }, { DataVersion: 9007199254740992 },
    { DataVersion: -1 }, { DataVersion: '9223372036854775808' }, { DataVersion: '1.1' },
  ])('rejects invalid envelope %j instead of returning an empty list', data => {
    expect(() => decodeRuntimeData(envelope(data), 'runtime', 'agent.list')).toThrow('Invalid GetRuntimeData response');
  });
  it('accepts safe integer versions and rejects invalid Payload through a dedicated decoder', async () => {
    expect(decodeRuntimeData(envelope({ SchemaVersion: 1 }), 'runtime', 'agent.list').schemaVersion).toBe('1');
    expect(() => decodeRuntimeData(envelope({ SchemaVersion: 2 }), 'runtime', 'agent.list')).toThrow();
    expect(decodeRuntimeData(envelope({ DataVersion: 0 }), 'runtime', 'agent.list').dataVersion).toBe('0');
    const { query, transport } = setup();
    vi.mocked(transport.read).mockResolvedValue(envelope({ Payload: '{}' }));
    await expect(query.listAgents({}, { runtimeId: 'runtime' })).rejects.toThrow('Fixture schema mismatch');
  });
  it('uses a separate, explicitly configured model decoder', async () => {
    const { reader, transport, agents, query } = setup();
    await expect(query.listAgentModels({}, { runtimeId: 'runtime' })).rejects.toThrow('not configured');
    expect(transport.read).not.toHaveBeenCalled();
    const models = vi.fn(() => ['fixture-model']);
    const modelQuery = new RuntimeAgentQuery(reader, { agents, models, modelDataType: 'agent.models' });
    vi.mocked(transport.read).mockResolvedValue(envelope({ DataType: 'agent.models', Payload: '{"fixture":true}' }));
    expect((await modelQuery.listAgentModels({}, { runtimeId: 'runtime' })).models).toEqual(['fixture-model']);
    expect(models).toHaveBeenCalledWith({ fixture: true });
    expect(agents).not.toHaveBeenCalled();
  });
  it('validates before querying and propagates authentication/network failures', async () => {
    const { query, transport, credential } = setup();
    await expect(query.listAgents({}, { runtimeId: '' })).rejects.toThrow();
    expect(transport.read).not.toHaveBeenCalled();
    vi.mocked(credential.waitForReady!).mockRejectedValueOnce(new Error('login failed'));
    await expect(query.listAgents({}, { runtimeId: 'runtime' })).rejects.toThrow('login failed');
    expect(transport.read).not.toHaveBeenCalled();
    vi.mocked(transport.read).mockRejectedValue(new Error('network failed'));
    await expect(query.listAgents({}, { runtimeId: 'runtime' })).rejects.toThrow('network failed');
    expect(transport.read).toHaveBeenCalledTimes(1);
  });
  it('rechecks cancellation after readiness and omits absent login region', async () => {
    const { query, transport, credential } = setup();
    const controller = new AbortController();
    vi.mocked(credential.waitForReady!).mockImplementationOnce(async () => { controller.abort(); });
    await expect(query.listAgents({ signal: controller.signal }, { runtimeId: 'runtime' })).rejects.toThrow('aborted');
    expect(transport.read).not.toHaveBeenCalled();
    credential.getLoginRegionId = () => '';
    await query.listAgents({}, { runtimeId: 'runtime' });
    expect(vi.mocked(transport.read).mock.calls[0][1]).not.toHaveProperty('LoginRegionId');
  });
});
