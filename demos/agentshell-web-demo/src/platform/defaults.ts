import { UNHANDLED } from '../sdk/sdk-bridge';
import { emit } from './events';
import { unsupported } from './errors';

const fullProfileCapabilities = [
  'localAgentExecution', 'localAgentAdministration', 'desktopContextCapture',
  'ambientDesktopSurfaces', 'desktopObservation', 'semanticTapeRecording',
  'localMcpAdministration', 'localPluginRuntime', 'localAutomation', 'localWorkspaceTooling',
  'systemVoiceSurfaces', 'multipleWindows', 'manualApplicationExit', 'mainWindowVoice',
  'appOta', 'mainWindowTray', 'remoteWorkspaceInteraction',
];
const initialSettings = {
  agentKitEnabled: true, agentKitDefaultEnabledVersion: 1,
  suiteEnabled: true, suiteDefaultEnabledVersion: 1,
  personalGraphEnabled: true, personalGraphDefaultOnVersion: 1,
  mcpExposureEnabled: false, multiWindowEnabled: false, crossDesktopConversationSyncEnabled: false,
  chatModeEnabled: true, disabledPlugins: [], developerModeEnabled: false,
};
let settings: Record<string, unknown> = { ...initialSettings };
let settingsRevision = 0;
const uiConfig = new Map<string, { pluginId: string; key: string; value: string; version: number; updatedAt: number }>();
const startupNotifications = new Set([
  'reveal_window_after_render', 'shell_window_ready', 'sync_native_window_chrome',
  'set_native_window_theme', 'set_app_language', 'set_effective_app_language',
]);
const disabledDiagnostics = new Set([
  'log_from_frontend', 'product_analytics_record_feature_operation',
  'product_analytics_record_page_view', 'product_analytics_record_interaction_event',
]);
const uiConfigKeys = new Set(['theme', 'language', 'appLanguage', 'app_language', 'preferred_language', 'appShortcuts', 'hotkeys']);
function settingsSnapshot() {
  return { content: JSON.stringify(settings), revision: settingsRevision, crossDesktopConversationSyncEnabled: false };
}
export async function invokeBrowserDefault(command: string, args: Record<string, unknown>): Promise<unknown> {
  if (startupNotifications.has(command)) return undefined;
  // Native diagnostics are deliberately disabled: no bodies, secrets, or unbounded console logs.
  if (disabledDiagnostics.has(command)) return false;
  switch (command) {
    case 'get_effective_shell_capabilities':
      // Same Full product policy as the local Shell. This permits feature entry;
      // command availability and execution authority are checked at their adapter boundary.
      return { schemaVersion: 1, profile: 'full', enabled: [...fullProfileCapabilities], denied: [] };
    case 'get_effective_shell_policy': return { manualSignOutVisible: true, autostartConfigurable: true };
    case 'get_effective_app_language':
      return { pluginId: 'system', key: 'preferred_language', value: uiConfig.get('system:preferred_language')?.value ?? 'null', version: null, source: 'browser', writable: true, reason: null };
    case 'configure_linux_window_frame': return false;
    case 'prepare_window_for_text_input': window.focus(); return document.hasFocus();
    case 'get_native_window_theme': return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    case 'read_shell_settings_snapshot': return settingsSnapshot();
    case 'write_shell_settings': {
      if (typeof args.content !== 'string' || args.content.length > 64 * 1024) throw new Error('Invalid browser presentation settings');
      if (args.expectedRevision != null && args.expectedRevision !== settingsRevision) throw new Error('revision conflict');
      const next = JSON.parse(args.content);
      if (!next || typeof next !== 'object' || Array.isArray(next)) throw new Error('Invalid browser presentation settings');
      // Browser presentation settings are process-local; they never enable native Host capabilities.
      settings = { ...initialSettings, ...next };
      settingsRevision++;
      emit('shell-settings:changed', { revision: settingsRevision, originWindowLabel: 'main' });
      return settingsSnapshot();
    }
    case 'config_list': return [...uiConfig.values()].filter(entry => entry.pluginId === args.pluginId);
    case 'config_get': {
      const key = `${String(args.pluginId)}:${String(args.key)}`;
      const entry = uiConfig.get(key);
      if (!entry) throw Object.assign(new Error('Browser presentation setting not found'), { code: 'NOT_FOUND' });
      return entry;
    }
    case 'config_set': {
      if (!uiConfigKeys.has(String(args.key))) throw unsupported('persistent native config');
      const key = `${String(args.pluginId)}:${String(args.key)}`;
      if (typeof args.value !== 'string' || args.value.length > 16 * 1024) throw new Error('Invalid presentation value');
      const entry = { pluginId: String(args.pluginId), key: String(args.key), value: args.value, version: (uiConfig.get(key)?.version ?? 0) + 1, updatedAt: Date.now() };
      uiConfig.set(key, entry);
      emit('config:changed', { pluginId: entry.pluginId, key: entry.key, version: entry.version, action: 'set', originWindowLabel: 'main' });
      return entry;
    }
    case 'config_delete': {
      if (!uiConfigKeys.has(String(args.key))) throw unsupported('native config deletion');
      uiConfig.delete(`${String(args.pluginId)}:${String(args.key)}`); return undefined;
    }
    case 'dev_tool_get_env': return { osType: 'web', osVersion: '', osArch: '', appVersion: '0.1.0',
      isCloudInstance: false, cloudInstanceId: null, cloudRegionId: null,
      isEnvSwitchable: false, isDevToolAvailable: false, deployEnv: 'production' };
    case 'get_exit_confirmation':
    case 'app_exit_prompt_pending': return null;
    default: return UNHANDLED;
  }
}
