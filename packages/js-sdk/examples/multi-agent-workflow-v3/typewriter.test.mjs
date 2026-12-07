import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StreamPrinter } from './typewriter.mjs';

test('historical text is immediate; appended text prints progressively and catches up', () => {
  const printer = new StreamPrinter();
  printer.reconcile([{ key: 'reasoning', text: '历史内容', animateNew: true }], { instant: true });
  assert.equal(printer.display('reasoning'), '历史内容');
  printer.reconcile([{ key: 'reasoning', text: '历史内容' + '新增内容'.repeat(30) }]);
  const first = printer.advance().get('reasoning');
  assert.ok(first.startsWith('历史内容'));
  assert.ok(first.length < printer.rows.get('reasoning').target.length);
  for (let i = 0; i < 100 && printer.hasPending(); i++) printer.advance();
  assert.equal(printer.display('reasoning'), '历史内容' + '新增内容'.repeat(30));
});

test('new running text prints; completed snapshots, replacements and removals do not linger', () => {
  const printer = new StreamPrinter();
  printer.reconcile([{ key: 'running', text: '1234567890', animateNew: true }, { key: 'done', text: '完整结果' }]);
  assert.equal(printer.display('running'), '');
  assert.equal(printer.display('done'), '完整结果');
  printer.advance();
  printer.reconcile([{ key: 'running', text: '已脱敏' }]);
  assert.equal(printer.display('running'), '已脱敏');
  printer.reconcile([]);
  assert.equal(printer.display('running'), '');
  assert.equal(printer.hasPending(), false);
});

test('printer never splits a Unicode surrogate pair and reset drops old conversation', () => {
  const printer = new StreamPrinter();
  printer.reconcile([{ key: 'emoji', text: '😀'.repeat(20), animateNew: true }]);
  const output = printer.advance().get('emoji');
  assert.equal(output.length % 2, 0);
  assert.ok(!output.includes('\ufffd'));
  printer.reset();
  assert.equal(printer.display('emoji'), '');
});

test('long chunks keep only a short visual backlog and finish promptly', () => {
  const printer = new StreamPrinter();
  const content = '长内容'.repeat(40000);
  printer.reconcile([{ key: 'reasoning', text: content, animateNew: true }]);
  assert.ok(content.length - printer.display('reasoning').length <= 480);
  let frames = 0;
  while (printer.hasPending() && frames < 20) { printer.advance(); frames++; }
  assert.equal(printer.display('reasoning'), content);
  assert.ok(frames < 20);
});

test('completion flushes an unfinished animation without waiting for more frames', () => {
  const printer = new StreamPrinter();
  const text = '尚在输出'.repeat(100);
  printer.reconcile([{ key: 'message', text, animateNew: true }]);
  printer.advance();
  assert.ok(printer.pending('message'));
  printer.reconcile([{ key: 'message', text, complete: true }]);
  assert.equal(printer.display('message'), text);
  assert.equal(printer.hasPending(), false);
});
