/**
 * Minimal in-memory IndexedDB used by the ag-message tests under the Node
 * environment. It implements exactly the subset `IndexedDbAgMessageStore`
 * uses, with transaction serialization and write-failure injection so the
 * multi-tab identity race and the quota/store-blocked paths are exercised
 * through the real store implementation.
 *
 * This file is test support, not shipped code (it is not part of any entry).
 */

import { AG_MESSAGE_DB_NAME, AG_MESSAGE_DB_VERSION } from '../store';
import type {
  IndexedDbDatabaseLike, IndexedDbFactoryLike, IndexedDbObjectStoreLike, IndexedDbOpenRequestLike,
  IndexedDbRequestLike, IndexedDbTransactionLike,
} from '../store';

type Row = Record<string, unknown>;

interface FakeStore {
  keyPath: string;
  data: Map<unknown, Row>;
}

interface FakeDatabaseState {
  version: number;
  stores: Map<string, FakeStore>;
}

export interface FakeIndexedDbOptions {
  /** Return an Error to fail a `put`; used to simulate quota exhaustion. */
  failPuts?: (storeName: string, value: unknown) => Error | null;
}

function clone<T>(value: T): T {
  if (value === undefined || value === null || typeof value !== 'object') return value;
  const structured = (globalThis as { structuredClone?: <V>(input: V) => V }).structuredClone;
  if (typeof structured === 'function') return structured(value);
  return JSON.parse(JSON.stringify(value)) as T;
}

class FakeRequest<T = unknown> implements IndexedDbRequestLike {
  result: unknown = undefined;
  error: unknown = null;
  onsuccess: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  succeed(result: T): void {
    this.result = result;
    queueMicrotask(() => this.onsuccess?.({ target: this }));
  }

  fail(error: unknown): void {
    this.error = error;
    queueMicrotask(() => this.onerror?.({ target: this }));
  }
}

class FakeObjectStore implements IndexedDbObjectStoreLike {
  constructor(
    private readonly tx: FakeTransaction,
    private readonly name: string,
    private readonly store: FakeStore,
    private readonly options: FakeIndexedDbOptions,
  ) {}

  private rowKey(value: unknown): unknown {
    const row = value as Row;
    return row[this.store.keyPath];
  }

  get(key: unknown): IndexedDbRequestLike {
    const request = new FakeRequest<Row | undefined>();
    this.tx.enqueue(() => {
      request.succeed(clone(this.store.data.get(key)));
    });
    return request;
  }

  getAll(): IndexedDbRequestLike {
    const request = new FakeRequest<Row[]>();
    this.tx.enqueue(() => {
      request.succeed([...this.store.data.values()].map((row) => clone(row)));
    });
    return request;
  }

  add(value: unknown): IndexedDbRequestLike {
    const request = new FakeRequest<unknown>();
    this.tx.enqueue(() => {
      const key = this.rowKey(value);
      if (key === undefined || key === null) {
        request.fail(new Error('FakeIndexedDB: add requires the keyPath value'));
        this.tx.fail(new Error('FakeIndexedDB: add requires the keyPath value'));
        return;
      }
      if (this.store.data.has(key)) {
        const error = new Error(`FakeIndexedDB: ConstraintError for key ${String(key)}`);
        error.name = 'ConstraintError';
        request.fail(error);
        this.tx.fail(error);
        return;
      }
      this.store.data.set(key, clone(value as Row));
      request.succeed(key);
    });
    return request;
  }

  put(value: unknown): IndexedDbRequestLike {
    const request = new FakeRequest<unknown>();
    this.tx.enqueue(() => {
      const injected = this.options.failPuts?.(this.name, value);
      if (injected) {
        request.fail(injected);
        this.tx.fail(injected);
        return;
      }
      const key = this.rowKey(value);
      if (key === undefined || key === null) {
        const error = new Error('FakeIndexedDB: put requires the keyPath value');
        request.fail(error);
        this.tx.fail(error);
        return;
      }
      this.store.data.set(key, clone(value as Row));
      request.succeed(key);
    });
    return request;
  }

  delete(key: unknown): IndexedDbRequestLike {
    const request = new FakeRequest<undefined>();
    this.tx.enqueue(() => {
      this.store.data.delete(key);
      request.succeed(undefined);
    });
    return request;
  }

  clear(): IndexedDbRequestLike {
    const request = new FakeRequest<undefined>();
    this.tx.enqueue(() => {
      this.store.data.clear();
      request.succeed(undefined);
    });
    return request;
  }
}

class FakeTransaction implements IndexedDbTransactionLike {
  oncomplete: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onabort: ((event: unknown) => void) | null = null;
  error: unknown = null;

  private active = false;
  private finished = false;
  private aborted = false;
  private readonly pending: Array<() => void> = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly snapshots = new Map<string, Map<unknown, Row>>();
  private readonly touched = new Set<string>();

  constructor(
    private readonly db: FakeDatabase,
    private readonly scopes: readonly string[],
    private readonly options: FakeIndexedDbOptions,
  ) {}

  objectStore(name: string): IndexedDbObjectStoreLike {
    if (!this.scopes.includes(name)) {
      throw new Error(`FakeIndexedDB: object store ${name} is not in the transaction scope`);
    }
    const store = this.db.state.stores.get(name);
    if (!store) throw new Error(`FakeIndexedDB: unknown object store ${name}`);
    return new FakeObjectStore(this, name, store, this.options);
  }

  /** Called by the database lock when this transaction becomes the active one. */
  activate(): void {
    this.active = true;
    for (const scope of this.scopes) {
      const store = this.db.state.stores.get(scope);
      if (store) this.snapshots.set(scope, new Map(store.data));
    }
    const ops = this.pending.splice(0);
    for (const op of ops) op();
    this.schedule();
  }

  enqueue(op: () => void): void {
    if (this.finished) {
      op();
      return;
    }
    if (this.active) {
      op();
      this.schedule();
      return;
    }
    this.pending.push(op);
    // A transaction created while another one is active must not stall until
    // the pending operations arrive: the database lock calls activate().
  }

  fail(error: unknown): void {
    if (this.aborted) return;
    this.aborted = true;
    this.error = error;
    this.schedule();
  }

  abort(): void {
    if (this.finished) return;
    this.aborted = true;
    this.error = this.error ?? new Error('FakeIndexedDB: transaction aborted');
  }

  private schedule(): void {
    if (this.finished) return;
    if (this.timer !== null) clearTimeout(this.timer);
    // Commit only after the current microtask drain issued every follow-up
    // request of the awaiting caller.
    this.timer = setTimeout(() => this.finish(), 0);
  }

  private finish(): void {
    if (this.finished) return;
    this.finished = true;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.aborted) {
      for (const [name, snapshot] of this.snapshots) {
        const store = this.db.state.stores.get(name);
        if (store) store.data = snapshot;
      }
    }
    this.db.release(this);
    if (this.aborted) this.onabort?.({ target: this });
    else this.oncomplete?.({ target: this });
  }
}

class FakeDatabase implements IndexedDbDatabaseLike {
  readonly objectStoreNames: { contains(name: string): boolean };

  constructor(
    readonly state: FakeDatabaseState,
    private readonly lock: TransactionLock,
    private readonly options: FakeIndexedDbOptions,
  ) {
    this.objectStoreNames = { contains: (name: string) => state.stores.has(name) };
  }

  createObjectStore(name: string, options: { keyPath: string }): unknown {
    this.state.stores.set(name, { keyPath: options.keyPath, data: new Map() });
    return undefined;
  }

  transaction(names: string | string[], _mode: 'readonly' | 'readwrite'): IndexedDbTransactionLike {
    const scopes = Array.isArray(names) ? names : [names];
    const tx = new FakeTransaction(this, scopes, this.options);
    this.lock.acquire(tx);
    return tx;
  }

  release(tx: FakeTransaction): void {
    this.lock.release(tx);
  }

  close(): void {
    // Connections are views over the shared database state; nothing to do.
  }
}

/** Serializes overlapping transactions the way a real IndexedDB connection does. */
class TransactionLock {
  private active: FakeTransaction | null = null;
  private readonly queue: FakeTransaction[] = [];

  acquire(tx: FakeTransaction): void {
    this.queue.push(tx);
    this.pump();
  }

  release(tx: FakeTransaction): void {
    if (this.active === tx) {
      this.active = null;
      this.pump();
    } else {
      const index = this.queue.indexOf(tx);
      if (index >= 0) this.queue.splice(index, 1);
    }
  }

  private pump(): void {
    if (this.active !== null || this.queue.length === 0) return;
    const next = this.queue.shift()!;
    this.active = next;
    next.activate();
  }
}

export interface FakeIndexedDb {
  factory: IndexedDbFactoryLike;
  reset(): void;
}

export function createFakeIndexedDb(options: FakeIndexedDbOptions = {}): FakeIndexedDb {
  const databases = new Map<string, FakeDatabaseState>();
  const locks = new Map<string, TransactionLock>();

  const factory: IndexedDbFactoryLike = {
    open(name: string, version = AG_MESSAGE_DB_VERSION): IndexedDbOpenRequestLike {
      const fake = new FakeRequest<IndexedDbDatabaseLike>();
      const request = fake as unknown as IndexedDbOpenRequestLike;
      request.onupgradeneeded = null;
      request.onblocked = null;
      const existing = databases.get(name);
      const state = existing ?? { version, stores: new Map<string, FakeStore>() };
      databases.set(name, state);
      let needsUpgrade = false;
      if (!existing) {
        state.version = version;
        needsUpgrade = true;
      } else if (state.version < version) {
        state.version = version;
        needsUpgrade = true;
      }
      const lock = locks.get(name) ?? new TransactionLock();
      locks.set(name, lock);
      const db = new FakeDatabase(state, lock, options);
      fake.result = db;
      queueMicrotask(() => {
        // `request.result` is the database during upgradeneeded, exactly like
        // the real IndexedDB contract.
        if (needsUpgrade) request.onupgradeneeded?.({ target: request });
        fake.succeed(db);
      });
      return request;
    },
  };

  return {
    factory,
    reset: () => {
      databases.clear();
      locks.clear();
    },
  };
}

export const FAKE_INDEXED_DB_NAME = AG_MESSAGE_DB_NAME;
