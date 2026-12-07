// Load only the selected SDK so the Go demo can run without a Node browser bundle.
export async function createDemoClient(backend, options, config = {}) {
  if (backend === 'go') {
    const {GoDemoClient} = await import('./go-demo-client.mjs');
    return GoDemoClient.connect(options, config);
  }
  if (backend !== 'node') throw Object.assign(new Error('INVALID_ARGUMENT'), {code:'INVALID_ARGUMENT'});
  let Client;
  try { ({Client} = await import('../../dist-browser/v3/index.mjs')); }
  catch { throw Object.assign(new Error('SDK_UNAVAILABLE'), {code:'SDK_UNAVAILABLE',outcome:'not_started',retryable:false}); }
  return Client.create(options, config);
}
