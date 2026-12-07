import { describe, expect, it, vi } from 'vitest';
import { IDBFactory, IDBDatabase, IDBObjectStore } from 'fake-indexeddb';
import { IndexedDbAgMessageStore, type DurableRecord, type IndexedDbFactoryLike } from './store';

const id = 'agv_atomic';
function record(seq: number): DurableRecord {
  return { groupId:id, seq:String(seq), messageId:`m-${seq}`, clientMessageId:`c-${seq}`, senderUserId:'sender',
    data:{type:'batch',seq}, dataHash:`hash-${seq}`,receivedAtMs:1,localOrigin:false };
}
function store(): IndexedDbAgMessageStore {
  const s=new IndexedDbAgMessageStore(new IDBFactory() as unknown as IndexedDbFactoryLike);
  s.bindAuthenticatedUser('batch-owner');return s;
}

describe('history page atomic transaction with real fake-indexeddb', () => {
  it('commits 500 rows and the cursor in one transaction and deduplicates replays', async () => {
    const s=store();await s.loadCursors(id);
    const spy=vi.spyOn(IDBDatabase.prototype,'transaction');
    try {
      const rows=Array.from({length:500},(_,i)=>record(i+1));
      const result=await s.appendDurableBatch(rows);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(result).toHaveLength(500);
      expect(result.every(r=>r.receivedSeq==='500'&&!r.gap&&!r.duplicate)).toBe(true);
      const duplicate=await s.appendDurableBatch(rows);
      expect(duplicate.every(r=>r.duplicate&&r.receivedSeq==='500')).toBe(true);
    } finally {spy.mockRestore();}
    expect((await s.loadCursors(id)).receivedSeq).toBe('500');
    expect(await s.loadDurable(id,'0',501)).toHaveLength(500);
    await s.close();
  });

  it('rolls back earlier inserted rows on a mid-page identity conflict', async () => {
    const s=store();await s.appendDurable(record(2));
    await expect(s.appendDurableBatch([record(1),{...record(2),senderUserId:'forged'}])).rejects.toMatchObject({code:'MESSAGE_CONFLICT'});
    expect((await s.loadDurable(id,'0',10)).map(r=>r.seq)).toEqual(['2']);
    expect((await s.loadCursors(id)).receivedSeq).toBe('0');
    await s.appendDurableBatch([record(1),record(2),record(3)]);
    expect((await s.loadCursors(id)).receivedSeq).toBe('3');
    await s.close();
  });

  it('rolls back the whole page when a put throws after the first successful put', async () => {
    const s=store();await s.loadCursors(id);
    const put=IDBObjectStore.prototype.put;
    const spy=vi.spyOn(IDBObjectStore.prototype,'put').mockImplementation(function(this: IDBObjectStore,value,...args){
      if(this.name==='inbox'&&(value as DurableRecord).seq==='2')throw new DOMException('quota exceeded','QuotaExceededError');
      return put.call(this,value,...args);
    });
    try {await expect(s.appendDurableBatch([record(1),record(2),record(3)])).rejects.toThrow();}
    finally {spy.mockRestore();}
    expect(await s.loadDurable(id,'0',10)).toEqual([]);
    expect((await s.loadCursors(id)).receivedSeq).toBe('0');
    await s.close();
  });

  it('never commits a history-page hole, including a single-row page', async () => {
    const s=store();
    await expect(s.appendDurableBatch([record(1),record(3)])).rejects.toMatchObject({code:'CONFLICT'});
    await expect(s.appendDurableBatch([record(3)])).rejects.toMatchObject({code:'CONFLICT'});
    expect(await s.loadDurable(id,'0',10)).toEqual([]);
    expect((await s.loadCursors(id)).receivedSeq).toBe('0');
    // A live Push may still be staged out of order until history fills it.
    expect((await s.appendDurable(record(3))).gap).toBe(true);
    await s.appendDurableBatch([record(1),record(2)]);
    expect((await s.loadCursors(id)).receivedSeq).toBe('3');
    await s.close();
  });

  it('refuses mixed-group or oversized batches before writing', async () => {
    const s=store();
    await expect(s.appendDurableBatch([record(1),{...record(2),groupId:'agv_other'}])).rejects.toMatchObject({code:'INVALID_ARGUMENT'});
    await expect(s.appendDurableBatch(Array.from({length:501},(_,i)=>record(i+1)))).rejects.toMatchObject({code:'INVALID_ARGUMENT'});
    expect(await s.loadDurable(id,'0',200)).toEqual([]);
    await s.close();
  });

  it('serializes page commits, live Push and application cursor writes without losing progress', async () => {
    const s=store();
    await Promise.all([
      s.appendDurableBatch(Array.from({length:100},(_,i)=>record(i+1))),
      s.appendDurable(record(101)),
    ]);
    expect((await s.loadCursors(id)).receivedSeq).toBe('101');
    await s.markApplied(id,'99');
    await Promise.all([s.appendDurableBatch([record(102),record(103)]),s.markApplied(id,'100')]);
    expect(await s.loadCursors(id)).toMatchObject({receivedSeq:'103',appliedSeq:'100'});
    expect(await s.loadDurable(id,'0',200)).toHaveLength(103);
    await s.close();
  });
});
