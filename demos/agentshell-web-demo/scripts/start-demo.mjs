import { selectedBackend } from './native-backend-server.mjs';
const backend = selectedBackend();
process.env.DEMO_SDK_BACKEND = backend;
if (backend !== 'node') { const { buildNative } = await import('./build-native.mjs'); await buildNative(backend); }
await import('./serve.mjs');
