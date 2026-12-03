import {BusinessError} from '../../service/business/common';
import type {EntOperationTask} from '../../../model/skill';

/** The mutation already returned. A malformed group cannot prove a completed subset. */
export class SkillTaskReceiptError extends BusinessError {
  constructor() { super('PROTOCOL_ERROR', 'Unverifiable skill task receipt', 'unknown'); }
}

export function skillTaskIds(value: unknown): string[] {
  const ids = value ?? [];
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !id.trim()))
    throw new SkillTaskReceiptError();
  return [...ids];
}

export function skillOperationTasks(value: unknown): EntOperationTask[] {
  const rows = value ?? [];
  if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object'
      || Array.isArray(row) || typeof row.TaskId !== 'string' || !row.TaskId.trim()))
    throw new SkillTaskReceiptError();
  return rows.map(row => ({skillId: (row.SkillId ?? '') as string, taskId: row.TaskId}));
}
