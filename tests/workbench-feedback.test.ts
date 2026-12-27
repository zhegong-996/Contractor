import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import test from 'node:test';
import { openFeedback } from '../src/workbench/feedback.ts';
import type { Work } from '../src/workbench/work-types.ts';

test('反馈按交付版本隔离，重试只记一次，汇总按当前记录复查且不复制正文', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const feedback = openFeedback({ db });
  const demo = { project: 'store', agent: 'reviewer' } as Work;
  for (const revision of ['first', 'second', 'second'])
    feedback.vote('mobile', demo, 'pm', revision, 'down', '仅限本次阅读的资料');
  assert.equal(feedback.list('mobile', 'first').length, 1);
  assert.equal(feedback.list('mobile', 'second').length, 1);
  const now = Date.now() + 1;
  const cycle = feedback.consider('store', now)!;
  assert.equal(cycle.state, 'considered');
  assert.equal(feedback.consider('store', now), undefined);
  assert.doesNotMatch(JSON.stringify(cycle), /仅限/);
  assert.equal(feedback.reports('store', cycle.subject!).length, 2);
  assert.deepEqual(feedback.reports('elsewhere', cycle.subject!), []);
  assert.deepEqual(feedback.reports('store', 'unrelated'), []);
  feedback.withdraw('mobile', 'first', 'pm');
  feedback.withdraw('mobile', 'first', 'pm');
  assert.deepEqual(feedback.reports('store', cycle.subject!), [{ ticket: 'mobile', revision: 'second', total: 1 }]);
  assert.equal(feedback.consider('store', now + 86400000)?.state, 'quiet');
  assert.equal(feedback.reports('store', cycle.subject!).length, 1);
  feedback.vote('mobile', demo, 'pm', 'second', 'up');
  assert.deepEqual(feedback.reports('store', cycle.subject!), []);
});
