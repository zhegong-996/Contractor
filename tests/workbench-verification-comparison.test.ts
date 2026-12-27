import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareAnswers } from '../workbench/src/consultation-summary.ts';
import { compareChecks, failedCaseNote, viewportChecks } from '../workbench/src/verification-comparison.ts';
import { freezeManualCases } from '../src/workbench/product-verification.ts';

test('门店小屏逐项比较，只比同一条件，旧通过记录不折算为本版证据', () => {
  const before = [280, 320, 360].map(width => ({ kind: 'browser' as const, id: 'w-' + width,
    title: width + 'px', expectation: '不溢出', state: width === 280 ? 'failed' as const : 'passed' as const }));
  const after = before.map(row => ({ ...row, state: 'passed' as const }));
  const diff = compareChecks(after, before);
  assert.equal(diff.changed, 1);
  assert.equal(diff.items[0]?.resolved, true);
  assert.equal(compareChecks([{ ...after[1]!, state: 'pending' }], before).items[0]?.status, '通过 → 待重测');
  assert.equal(compareChecks([], before).removed.length, 3);
  assert.equal(compareChecks([{ ...after[0]!, expectation: '不少于 244px' }], before).items[0]?.resolved, false);
  assert.equal(failedCaseNote({ ...before[0]!, detail: '宽度 220px' }), '280px未通过。\n通过条件：不溢出\n实际结果：宽度 220px');
});
test('人工条件重排保留身份，修改预期生成独立编号', () => {
  const small = { title: '280px', expectation: '正文至少244px' };
  const medium = { title: '320px', expectation: '全部可见' };
  const plan = freezeManualCases([small, medium]);
  const reordered = freezeManualCases([medium, small], plan);
  assert.deepEqual(reordered.map(row => row.id), ['task-2', 'task-1']);
  const edited = freezeManualCases([{ ...medium, expectation: '可以换行' }, small], reordered);
  assert.notEqual(edited[0]!.id, 'task-2');
  assert.equal(edited[1]!.id, 'task-1');
});

test('屏宽建议只提取明确的多档宽度，不将单个长度、日期和百分比变成核对项', () => {
  const expected = ['280px 显示效果', '320px 显示效果', '360px 显示效果'];
  for (const text of ['小屏幕 280、320、360px', '按 280px / 320px / 360px 宽度', '视口 280px，320 px，360px，360px'])
    assert.deepEqual(viewportChecks(text).map(row => row.title), expected);
  for (const text of ['小屏下至少 244px', '300px、400px 的照片', '宽度 90%、100%', '小屏 2026/12/26', '视口 280、280px'])
    assert.deepEqual(viewportChecks(text), []);
});

test('多人回复只有明确相同表述才合并，未读、超时和相反的核对结果需要分别呈现', () => {
  const one = { ticket: '1', speaker: { name: '设计' }, status: 'answered',
    text: '280 px：通过。\n按原型保留字号。\n按原型保留字号。\nhttps://example.invalid' };
  const two = { ...one, ticket: '2', speaker: { name: '测试' },
    text: '280px：未通过。按原型保留字号。\nhttps://example.invalid' };
  const both = compareAnswers([one, two]);
  assert.deepEqual(both.common, ['按原型保留字号']);
  assert.deepEqual(both.conflicts, ['280px']);
  const waiting = compareAnswers([one, { ...two, status: 'waiting' }]);
  assert.deepEqual(waiting.pending, ['测试']);
  assert.deepEqual(waiting.common, []);
  assert.deepEqual(waiting.conflicts, []);
  assert.equal(waiting.quotes.length, 1);
});
