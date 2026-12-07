import { subscribe } from './events';

type Entry = { command: string; started: number; resolved: number; rejected: number; lastCode?: string };
const entries = new Map<string, Entry>();
const omitted = new Set(['log_from_frontend', 'log_from_frontend_batch', 'product_analytics_record_feature_operation',
  'product_analytics_record_page_view', 'product_analytics_record_interaction_event']);
const allowedCodes = new Set(['UNSUPPORTED', 'INVALID_ARGUMENT', 'UNAUTHENTICATED', 'FORBIDDEN', 'SYNC_NOT_READY',
  'NOT_FOUND', 'CONFLICT', 'OUTCOME_UNKNOWN', 'TIMEOUT', 'CANCELLED', 'PROTOCOL_ERROR', 'CLIENT_CLOSED',
  'runtime.initializing', 'runtime.unavailable', 'runtime.protocol_mismatch', 'capability.unsupported',
  'conversation.invalid_request', 'conversation.not_found', 'configuration.failed', 'auth.required', 'auth.invalid_context', 'auth.stale_epoch']);

/** Aggregate test diagnostics only: no args, bodies, identities, tokens or error prose.
 * Fixed 512 command-name budget; no timers, console output, files or telemetry. */
export function trackBrowserCommand(command: string) {
  if (!/^[a-z][a-z0-9_:.-]{0,95}$/.test(command) || omitted.has(command)) return undefined;
  let entry = entries.get(command);
  if (!entry) {
    if (entries.size >= 512) entries.delete(entries.keys().next().value!);
    entry = { command, started: 0, resolved: 0, rejected: 0 }; entries.set(command, entry);
  }
  entry.started = Math.min(Number.MAX_SAFE_INTEGER, entry.started + 1);
  const captured = entry;
  return (error?: unknown) => {
    if (entries.get(command) !== captured) return;
    if (error === undefined) captured.resolved = Math.min(Number.MAX_SAFE_INTEGER, captured.resolved + 1);
    else {
      captured.rejected = Math.min(Number.MAX_SAFE_INTEGER, captured.rejected + 1);
      const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
      captured.lastCode = typeof code === 'string' && allowedCodes.has(code) ? code : 'UNKNOWN';
    }
  };
}
export const inspectBrowserCommands = () => [...entries.values()].map(entry => ({ ...entry }));
subscribe('demo:sdk-connection-changed', () => entries.clear());
