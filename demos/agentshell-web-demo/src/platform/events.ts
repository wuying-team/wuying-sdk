export interface Event<T = unknown> { event: string; id: number; payload: T }
export type UnlistenFn = () => void;
export type EventCallback<T> = (event: Event<T>) => void;
const listeners = new Map<string, Set<EventCallback<unknown>>>();
let sequence = 0;

/** Browser-local presentation notifications. Never transports authority or credentials. */
export function emit<T>(name: string, payload?: T): void {
  const event: Event<T | undefined> = { event: name, id: ++sequence, payload };
  const callbacks = [...(listeners.get(name) ?? [])];
  queueMicrotask(() => {
    for (const callback of callbacks) {
      if (!listeners.get(name)?.has(callback)) continue;
      try { callback(event); } catch { /* One subscriber cannot stop other subscribers. */ }
    }
  });
}

export function subscribe<T>(name: string, callback: EventCallback<T>): UnlistenFn {
  let bucket = listeners.get(name);
  if (!bucket) { bucket = new Set(); listeners.set(name, bucket); }
  const listener = callback as EventCallback<unknown>;
  bucket.add(listener);
  return () => { bucket.delete(listener); if (!bucket.size) listeners.delete(name); };
}

export function clearEvents(): void { listeners.clear(); }
