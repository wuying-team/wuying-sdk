import { sha256Hex } from '../../integrate/agentim/message/canonical';
import type { ListOptions, Page, Snapshot, Projection } from '../../../model/business';
import { BusinessError, canonical, uuid } from './common';
import { limit } from './service';

// A cursor never grants access: the underlying query authenticates every page.
// Bind to the authenticated principal (or an isolated owner for standalone adapters).
export class ListPagination {
  private readonly fallbackOwner = uuid();
  constructor(private readonly identity?: () => string | undefined) {}
  private owner(): string { const identity=this.identity?.(); return identity ? sha256Hex(new TextEncoder().encode(identity)) : this.fallbackOwner; }
  private cursor(value: string | undefined, scope: unknown): Record<string, unknown> | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || !value || value.length > 16384) throw new BusinessError('INVALID_ARGUMENT', 'Invalid cursor');
    let c: Record<string, unknown>;
    try { c = JSON.parse(decodeURIComponent(value)); } catch { throw new BusinessError('INVALID_ARGUMENT', 'Invalid cursor'); }
    if (!c || c.version !== 1 || c.owner !== this.owner() || c.scope !== canonical(scope)) throw new BusinessError('INVALID_ARGUMENT', 'Cursor scope or filter mismatch');
    return c;
  }
  private encode(scope: unknown, fields: object): string { return encodeURIComponent(JSON.stringify({version: 1, owner: this.owner(), scope: canonical(scope), ...fields})); }
  page<T>(values: T[], options: ListOptions, scope: unknown): Page<T> {
    const size = limit(options), c = this.cursor(options.cursor, scope);
    // Exact collection contents are fingerprinted; changes expire rather than skip rows.
    const revision = sha256Hex(new TextEncoder().encode(canonical(values)));
    if (c && c.revision !== revision) throw new BusinessError('CURSOR_EXPIRED', 'List changed; restart from the first page');
    const offset = c?.offset ?? 0;
    if (!Number.isSafeInteger(offset) || Number(offset) < 0 || Number(offset) > values.length || c && c.kind !== 'local') throw new BusinessError('INVALID_ARGUMENT', 'Invalid cursor boundary');
    const end = Number(offset) + size;
    return {items: values.slice(Number(offset), end), nextCursor: end < values.length ? this.encode(scope, {kind: 'local', revision, offset: end}) : null};
  }
  snapshot<T>(value: Snapshot<T[]>, options: ListOptions, scope: unknown): Page<T> & {projection: Projection} {
    return {...this.page(value.data, options, scope), projection: value.projection};
  }
  async numbered<T>(options: ListOptions, scope: unknown, fetch: (pageNumber: number, pageSize: number) => Promise<{items: T[]; totalCount: number}>): Promise<Page<T>> {
    const size = limit(options), c = this.cursor(options.cursor, scope);
    if (c && (c.kind !== 'numbered' || c.size !== size || !Number.isSafeInteger(c.page) || Number(c.page) < 1)) throw new BusinessError('INVALID_ARGUMENT', 'Keep the same limit when following a cursor');
    const pageNumber = c ? Number(c.page) : 1, result = await fetch(pageNumber, size);
    if (!Number.isSafeInteger(result.totalCount) || result.totalCount < 0 || result.items.length > size) throw new BusinessError('PROTOCOL_ERROR', 'Invalid upstream page');
    if (c && c.total !== result.totalCount) throw new BusinessError('CURSOR_EXPIRED', 'List changed; restart from the first page');
    const offset = (pageNumber - 1) * size;
    if (offset + result.items.length < result.totalCount && result.items.length !== size) throw new BusinessError('UNSUPPORTED', 'Upstream truncated a page without a continuation');
    return {items: result.items, nextCursor: offset + result.items.length < result.totalCount ? this.encode(scope, {kind: 'numbered', size, total: result.totalCount, page: pageNumber + 1}) : null};
  }
}
export function splitListOptions<T extends ListOptions>(request: T): [Omit<T, keyof ListOptions>, ListOptions] {
  const {limit: size, cursor, ...scope} = structuredClone(request);
  const options = {limit: size, cursor}; limit(options);
  if (cursor !== undefined && (typeof cursor !== 'string' || !cursor || cursor.length > 16384)) throw new BusinessError('INVALID_ARGUMENT', 'Invalid cursor');
  return [scope, options];
}
export function flattenPage<T>(result: Snapshot<Page<T>>): Page<T> & {projection: Projection} { return {...result.data, projection: result.projection}; }

/** Stable user binding lets separate CLI invocations continue the same authorized list. */
export function cloudListOwner(container: import('../../container/container').ServiceContainer | undefined): string | undefined {
  const cred=container?.credential?.(), user=cred?.getEndUserId?.();
  return user ? canonical({user,sessionId:cred?.getSessionId?.(),clientId:container?.config?.().clientId()}) : undefined;
}
