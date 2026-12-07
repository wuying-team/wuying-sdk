export function unsupported(operation: string): Error & { code: string } {
  return Object.assign(new Error(`[runtime.unsupported] Browser demo does not support ${operation}`), { code: 'UNSUPPORTED' });
}
