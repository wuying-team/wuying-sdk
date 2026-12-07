import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const browserArtifact = process.argv[2];
const exercise = `
  globalThis.fetch = async () => { throw new Error('Unexpected network request'); };
  for (const key of ['LegacyAgentManager', 'LegacyConversationManager', 'SingleAgentManager', 'SessionStatus', 'LegacyMessage']) assert.equal(key in sdk, false, key);
  assert.equal(sdk.ErrorCode.ErrCodeIMNotReady, 'IM_NOT_READY');
  assert.equal(sdk.ErrorCode.ErrCodeIMInitFailed, 'IM_INIT_FAILED');
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const client = sdk.Client.create({ loginToken: 'fixture-token', sessionId: 'fixture-session', endUserId: 'fixture-user' }, { logger, streaming: { enabled: true } });
  try {
    // Customer artifacts must not publish internal transport control.
    assert.equal('subscribeStreamEvents' in client, false);
    await client.getAuthCodeCredential().waitForReady({});
    assert.equal(typeof (await client.buildRuntimeManager({})).listRuntimes, 'function');
    assert.equal('listRuntimes' in (await client.buildAgentManager({})), false);
    assert.equal('buildCloudAgentManager' in client, false);
    assert.equal('CloudAgentManager' in sdk, false);
    assert.equal(typeof (await client.buildConversationManager({})).subscribeMessages, 'function');
    assert.equal(typeof (await client.buildConversationManager({})).sendMessageAndWait, 'function');
    assert.equal('syncConversation' in (await client.buildConversationManager({})), false);
    assert.equal('listGroups' in (await client.buildConversationManager({})), false);
    assert.equal('syncGroup' in (await client.buildConversationManager({})), false);
    assert.equal('listGroupSyncStates' in (await client.buildConversationManager({})), false);
    assert.equal('subscribeGroupSyncStates' in (await client.buildConversationManager({})), false);
    assert.equal(typeof (await client.buildAttachmentManager({})).stageAttachment, 'function');
    assert.equal(typeof (await client.buildWorkspaceManager({})).listWorkspaces, 'function');
    assert.equal('buildResourceManager' in client, false);
    assert.equal('ResourceManager' in sdk, false);
    // Exercise the final package's public Manager -> Service -> production read
    // dispatch, not just symbol existence. Only auth/transport are fixtures.
    const conversations = await client.buildConversationManager({});
    const integration = conversations.service.integration;
    const scope = {tenantId:'tenant',userId:'user',runtimeId:'runtime',installationId:'installation',authGeneration:'auth'};
    integration.ready = async () => ({principal:{tenantId:'tenant',userId:'user'},scopes:[scope]});
    integration.start = async () => {};
    const target = {target:'fixture-machine',scope};
    integration.target = () => target;
    let fileCalls = 0;
    integration.rpc = async (_target, method, params) => {
      assert.equal(method, 'gateway.readMessageFiles'); fileCalls++;
      assert.equal(params.schemaVersion, 1);
      assert.equal(params.conversationId, 'conversation');
      assert.deepEqual(params.messages, [{messageId:'plain-user'},{messageId:'plain-agent'}]);
      return {schemaVersion:1,conversationId:params.conversationId,messages:params.messages.map(m=>({messageId:m.messageId,files:[],resourceRevision:'rev',coverage:'complete'}))};
    };
    const result = await conversations.getMessageFiles({}, {runtimeId:'runtime',conversationId:'conversation',messages:[{messageId:'plain-user'},{messageId:'plain-agent'}]});
    assert.equal(fileCalls, 1);
    assert.deepEqual(result.data.messages.map(m=>m.files), [[],[]]);
    // Actual delivered public AttachmentManager -> receipt -> ConversationManager
    // -> production attachment prepare/send, with no source-module imports.
    const resources = await client.buildAttachmentManager({});
    const sent = [];
    const formal = {attachmentId:'formal',fileName:'notes.md',mimeType:'text/markdown',sizeBytes:66490,kind:'text'};
    integration.rpc = async (_target, method, params) => {
      if (method === 'initialize') return {methods:['gateway.attachImGroupFile','gateway.getImGroupAttachmentOperation']};
      if (method === 'gateway.attachImGroupFile' || method === 'gateway.getImGroupAttachmentOperation') return {schemaVersion:1,conversationId:params.conversationId,operationId:params.operationId,state:'ready',...formal};
      if (method === 'gateway.commitDraftAttachments') return [{id:'formal',kind:'text',name:'notes.md',mime:'text/markdown',size:66490}];
      if (method === 'gateway.prepareAttachmentsForTurn') {
        assert.deepEqual(params.parts,[{type:'text',text:'read'},{type:'attachment',attachmentId:'formal',kind:'text',name:'notes.md',mime:'text/markdown',size:66490}]);
        return [{type:'text',text:'read'},{type:'local_path',attachmentId:'formal',path:'/fixture/private'}];
      }
      assert.equal(method,'gateway.sendMessage');sent.push(params);
      assert.equal(JSON.stringify(params.inputParts).includes('/fixture/private'),false);
      assert.equal(params.inputParts[1].kind,'text');
      assert.equal(params.inputParts[1].size,66490);
      return {turnId:'turn',messageId:'reply',conversationMessage:{id:'user'}};
    };
    const imported = await resources.attachCloudFile({}, {runtimeId:'runtime',conversationId:'conversation',clientCommandId:'55b829f2-6eb8-4c6f-a137-c149de99434d',file:{regionId:'cn-hangzhou',driveId:'drive',fileId:'file'}});
    assert.equal(imported.kind,'text');assert.equal(imported.name,'notes.md');
    await conversations.sendMessage({}, {runtimeId:'runtime',conversationId:'conversation',text:'read',attachmentIds:[imported.attachmentId]});
    assert.equal(sent.length,1);
    const committed = await resources.commitDraftAttachments({}, {runtimeId:'runtime',conversationId:'conversation',draftId:'restored',attachmentIds:['staged']});
    assert.equal(committed[0].attachmentId,'formal');
    await conversations.sendMessage({}, {runtimeId:'runtime',conversationId:'conversation',text:'read',attachmentIds:[committed[0].attachmentId]});
    assert.equal(sent.length,2);
    assert.equal(typeof (await client.buildRuntimeManager({})).approveFotaUpdate, 'function');
    assert.equal(typeof (await client.buildCreditManager({})).describeCreditUsageInfo, 'function');
    assert.equal(typeof (await client.buildSkillManager({})).setSkillEnabled, 'function');
    for (const key of ['buildModelManager', 'imClient', 'buildSingleAgentManager', 'buildLegacyAgentManager', 'buildLegacyConversationManager', 'subscribeEvent', 'listSubscriptions']) assert.equal(key in client, false, key);
  } finally { await client.close(); }
  await assert.rejects(client.buildRuntimeManager({}), e => e.code === 'CLIENT_CLOSED');
  const quiet = sdk.Client.create({ loginToken:'fixture-token', sessionId:'fixture-session', endUserId:'fixture-user' }, { logger, relayRequestDiagnostics:false });
  try {
    const integration = (await quiet.buildConversationManager({})).service.integration;
    assert.equal(integration.relayRequestDiagnostics, false);
    assert.throws(() => sdk.Client.create({ loginToken:'fixture-token', sessionId:'fixture-session', endUserId:'fixture-user' }, { relayRequestDiagnostics:true }));
  } finally { await quiet.close(); }
`;
for (const format of ['cjs', 'esm', 'browser', ...(browserArtifact ? ['vendor'] : [])]) {
  // 浏览器包在加载时判断 window，先建立最小浏览器环境再动态导入；不为其注入 Node require。
  const imports = (format === 'browser' || format === 'vendor')
    ? `import assert from 'node:assert/strict'; import { IDBFactory } from 'fake-indexeddb'; globalThis.indexedDB = new IDBFactory(); globalThis.window = { crypto: globalThis.crypto, location: new URL('https://sdk-test.invalid/') }; const sdk = await import(${JSON.stringify(format === 'vendor' ? browserArtifact : './dist-browser/index.mjs')});`
    : format === 'esm'
    ? "import * as sdk from './dist/index.mjs'; import assert from 'node:assert/strict'; import { IDBFactory } from 'fake-indexeddb'; globalThis.indexedDB = new IDBFactory();"
    : "const sdk = require('./dist/index.js'); const assert = require('node:assert/strict'); globalThis.indexedDB = new (require('fake-indexeddb').IDBFactory)();";
  const result = spawnSync(process.execPath, [...(format !== 'cjs' ? ['--input-type=module'] : []), '--eval', imports + "\n(async () => {" + exercise + "\n})().catch(error => { console.error(error.message); process.exitCode = 1; });"], { cwd: root, encoding: 'utf8', timeout: 10000 });
  if (result.error || result.status !== 0) throw new Error(format + ' artifact smoke failed: ' + (result.error?.message ?? result.stderr));
  console.log(format.toUpperCase() + ' artifact smoke passed');
}
