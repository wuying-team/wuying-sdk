import { unsupported } from './errors';
/** Optional Canvas store API. Native disk durability is unavailable in this demo. */
export class LazyStore {
  private values = new Map<string, unknown>();
  constructor(_path: string, _options?: unknown) {}
  async get<T>(key: string): Promise<T | undefined> { return this.values.get(key) as T | undefined; }
  async set(key: string, value: unknown): Promise<void> { this.values.set(key, value); }
  async delete(key: string): Promise<boolean> { return this.values.delete(key); }
  async has(key: string): Promise<boolean> { return this.values.has(key); }
  async entries<T>(): Promise<[string, T][]> { return [...this.values.entries()] as [string, T][]; }
  async keys(): Promise<string[]> { return [...this.values.keys()]; }
  async clear(): Promise<void> { this.values.clear(); }
  async save(): Promise<void> { throw unsupported('durable native Canvas draft storage'); }
  async load(): Promise<void> { /* A fresh browser page has a fresh optional draft store. */ }
}
