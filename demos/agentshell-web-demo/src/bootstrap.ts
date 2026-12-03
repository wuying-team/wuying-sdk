// Mount only after the Host has checked its application-owned, bounded session.
document.documentElement.dataset.windowLabel = 'web';

// Mount AgentShell's pinned entry, routes, components and styles unchanged.
void installBrowserBrand().then(async () => {
  await installPreviewProtocol(readNativePreviewResource);
  const session = await restoreBrowserAuthSession();
  if (!session.isLoggedIn) history.replaceState(null, '', '/login');
  await import('../.cache/shell/src/main');
  const { inspectSDKAdapter } = await import('./sdk/diagnostics');
  Object.defineProperty(window, '__AGENTSHELL_DEMO_DIAGNOSTICS__', {
    value: inspectSDKAdapter, writable: false, configurable: false,
  });
});
import { installBrowserBrand } from './platform/brand';
import { installPreviewProtocol } from './platform/preview-protocol';
import { readNativePreviewResource } from './sdk/native-runtime';


import { restoreBrowserAuthSession } from './platform/auth';
