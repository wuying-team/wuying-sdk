import { invokeSDK, UNHANDLED } from '../sdk/sdk-bridge';
import { invokeBrowserDefault } from './defaults';
import { browserFileURL } from './files';
import { unsupported } from './errors';
import { invokeNativeRuntime } from '../sdk/native-runtime';
import { invokeBrowserAuth } from './auth';
import { nativeRuntimeFailure, nativeInteractionFailure } from './runtime-error';
import { trackBrowserCommand } from './command-diagnostics';
import { registerBrowserPreview, releaseBrowserPreview } from './preview-protocol';
export type InvokeArgs = Record<string, unknown> | number[] | ArrayBuffer | Uint8Array;
export interface InvokeOptions { headers?: HeadersInit }
async function dispatch<T>(command: string, args?: InvokeArgs, _options?: InvokeOptions): Promise<T> {
  const parameters = args && !(args instanceof ArrayBuffer) && !ArrayBuffer.isView(args) && !Array.isArray(args)
    ? args : {};
  const authResult = await invokeBrowserAuth(command, parameters);
  if (authResult !== UNHANDLED) return authResult as T;
  try {
    const sdkResult = await invokeSDK(command, parameters);
    if (sdkResult !== UNHANDLED) return sdkResult as T;
    const runtimeResult = await invokeNativeRuntime(command, parameters);
    if (runtimeResult !== UNHANDLED) {
      if (command === 'agent_gateway_remote_preview_start') {
        try { await registerBrowserPreview(runtimeResult); }
        catch (error) {
          const handleId = (runtimeResult as { handleId?: unknown })?.handleId;
          if (typeof handleId === 'string') await invokeNativeRuntime('agent_gateway_remote_preview_release', { handleId }).catch(() => {});
          throw error;
        }
      }
      return runtimeResult as T;
    }
  } catch (error) {
    throw ['agentcore_respond_interaction', 'agentcore_respond_permission'].includes(command)
      ? nativeInteractionFailure(error) : nativeRuntimeFailure(error);
  }
  const browserResult = await invokeBrowserDefault(command, parameters);
  if (browserResult !== UNHANDLED) return browserResult as T;
  throw unsupported(command);
}
export async function invoke<T>(command: string, args?: InvokeArgs, options?: InvokeOptions): Promise<T> {
  const finish = trackBrowserCommand(command);
  try { const result = await dispatch<T>(command, args, options); finish?.(); return result; }
  catch (error) { finish?.(error); throw error; }
  finally { if (command === 'agent_gateway_remote_preview_release') await releaseBrowserPreview((args as Record<string, unknown> | undefined)?.handleId); }
}
export function isTauri(): boolean { return false; }
export function convertFileSrc(path: string, _protocol?: string): string {
  return browserFileURL(path) ?? 'about:blank#unsupported-local-resource';
}
