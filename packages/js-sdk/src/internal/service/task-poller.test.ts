import {afterEach, describe, expect, it, vi} from 'vitest';
import {TaskPoller} from './task-poller';
import type {SkillRouter} from '../interfaces/interfaces';
import type {OperationTask} from '../../model/skill';

const logger={info(){},warn(){},error(){},debug(){}};
const task=(taskId: string,operationStatus='Success'): OperationTask => ({taskId,operationStatus,skillId:'s',skillName:'skill',operationType:'Install',errorMsg:'',gmtComplete:''});
afterEach(()=>vi.useRealTimers());

describe('Skill task waits',()=>{
  it('preserves failed task outcomes and clears interval and timeout after completion',async()=>{
    vi.useFakeTimers();
    const router={batchGetOperationTask:vi.fn(async()=>[task('a','Failed')])};
    const poller=new TaskPoller(router as unknown as SkillRouter,logger);
    const waiting=poller.watchTasks(['a'],60000);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await waiting).toEqual([task('a','Failed')]);
    expect(vi.getTimerCount()).toBe(0);
    poller.stop();
  });

  it('honors caller timeout and keeps completed tasks and IDs for outcome reconciliation',async()=>{
    vi.useFakeTimers();
    const router={batchGetOperationTask:vi.fn(async()=>[task('a')])};
    const poller=new TaskPoller(router as unknown as SkillRouter,logger);
    const waiting=poller.watchTasks(['a','b'],60000,{timeout:2500});
    const assertion=expect(waiting).rejects.toMatchObject({code:'TIMEOUT',taskIds:['a','b'],completedTasks:[task('a')]});
    await vi.advanceTimersByTimeAsync(2500);await assertion;
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10000);expect(router.batchGetOperationTask).toHaveBeenCalledTimes(1);
    poller.stop();
  });

  it('aborting one caller does not cancel another caller observing the same server task',async()=>{
    vi.useFakeTimers();
    const router={batchGetOperationTask:vi.fn(async()=>[task('a')])};
    const poller=new TaskPoller(router as unknown as SkillRouter,logger);
    const controller=new AbortController();
    const first=poller.watchTasks(['a'],60000,{signal:controller.signal});
    const second=poller.watchTasks(['a'],60000);
    const assertion=expect(first).rejects.toMatchObject({name:'AbortError'});controller.abort();await assertion;
    await vi.advanceTimersByTimeAsync(2000);expect(await second).toEqual([task('a')]);
    expect(vi.getTimerCount()).toBe(0);poller.stop();
  });

  it('stopping immediately rejects waits without leaving an unhandled delay or timeout',async()=>{
    vi.useFakeTimers();
    const poller=new TaskPoller({batchGetOperationTask:vi.fn()} as unknown as SkillRouter,logger);
    const waiting=poller.watchTasks(['a'],60000);
    const assertion=expect(waiting).rejects.toThrow('TaskPoller stopped');poller.stop();await assertion;
    expect(vi.getTimerCount()).toBe(0);
    await expect(poller.watchTasks(['a'],1000)).rejects.toThrow('stopped');
  });
});
