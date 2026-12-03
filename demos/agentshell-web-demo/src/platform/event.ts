import { emit as publish, subscribe, type EventCallback } from './events';
export type { Event, UnlistenFn, EventCallback } from './events';
export interface Options { target?: unknown }
export async function listen<T>(event: string, callback: EventCallback<T>, _options?: Options) {
  return subscribe(event, callback);
}
export async function once<T>(event: string, callback: EventCallback<T>, options?: Options) {
  let unlisten = () => {};
  unlisten = await listen<T>(event, value => { unlisten(); callback(value); }, options);
  return unlisten;
}
export async function emit<T>(event: string, payload?: T): Promise<void> { publish(event, payload); }
export async function emitTo<T>(target: string | { label?: string }, event: string, payload?: T): Promise<void> {
  const label = typeof target === 'string' ? target : target.label;
  // This demo has one browser window. Other native-window targets are not present.
  if (label === 'main' || label === undefined) publish(event, payload);
}
