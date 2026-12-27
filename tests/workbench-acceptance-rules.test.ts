import assert from 'node:assert/strict';
import test from 'node:test';
import { acceptanceRules } from '../src/workbench/acceptance-rules.ts';

test('验收知识按用例定位变化，时间、顺序与其他检查不影响现行规则', () => {
  const viewport = (id: number, width: number, note = '已通过当前条件', at = 'first') => ({
    kind: 'manual' as const, id: 'task-' + id, title: width + 'px',
    expectation: width + 'px 正文可读并换行', state: 'passed' as const,
    result: { id: 'task-' + id, passed: true, note, at, actor: 'owner', sequence: 1 },
  });
  const baseline = { revision: 'v1', version: 1, cases: [viewport(1, 280), viewport(2, 320), viewport(3, 360)] };
  const successor = { revision: 'v2', version: 2, cases: [viewport(1, 320, '已通过当前条件', 'second'),
    viewport(2, 280, '正文宽度实测 248px'), viewport(3, 390)] };
  const result = acceptanceRules(baseline, successor);
  assert.equal(result[0]?.source.revision, 'v1');
  assert.equal(result[0]?.update?.key, 'manual:task-2');
  assert.equal(result[0]?.update?.evidence, '正文宽度实测 248px');
  assert.equal(result[1]?.update, undefined);
  assert.deepEqual(result[2]?.update, { revision: 'v2', version: 2 });
  assert.ok(acceptanceRules(baseline).every(row => !row.update));
  const oneChange = acceptanceRules(baseline, { revision: 'v3', version: 3, cases: [
    viewport(1, 280, '正文至少 248px'), viewport(2, 320), viewport(3, 360),
  ] });
  assert.deepEqual(oneChange.filter(row => row.update).map(row => row.title), ['280px']);
});
