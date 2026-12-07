import { BusinessError } from './common';

export function required<T>(v: T | undefined): T { if (v === undefined) throw new BusinessError('SYNC_NOT_READY', 'Required data is not synchronized'); return v; }
export function strings(v: unknown): asserts v is string[] { if (!Array.isArray(v) || v.some(s => typeof s !== 'string' || !s.trim()) || new Set(v).size !== v.length) throw new BusinessError('INVALID_ARGUMENT', 'Expected distinct string identifiers'); }
