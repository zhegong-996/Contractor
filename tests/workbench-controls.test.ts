import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { answerHint, yieldsToPeer } from '../src/workbench/channel-links.ts';
import { SourceEvents } from '../src/workbench/source-events.ts';
import { mergeRecall } from '../src/workbench/semantic-recall.ts';
import { selectProjectAgent } from '../src/workbench/router.ts';
import type { KnowledgeEntry } from '../src/workbench/knowledge.ts';
import type { Agent } from '../src/workbench/config.ts';

test('飞书答复区分群聊和单聊，按点名顺序让出多机器人对话', () => {
  const command = '/答 ' + 'a'.repeat(32) + ' 2';
  assert.match(answerHint(command, false, 'thread')!, /单聊/);
  assert.match(answerHint('/答 2', true, undefined)!, /待办编号/);
  assert.equal(answerHint('/答 2', false, 'thread'), undefined);
  assert.equal(answerHint(command, true, undefined), undefined);
  assert.ok(answerHint('/答 2', false, undefined));
  const bot = { appId: 'our-app', botId: 'our-bot', peerBotIds: ['other'] };
  assert.ok(yieldsToPeer([{ id: 'person' }, { id: 'other' }, { id: 'our-bot' }], bot));
  assert.ok(!yieldsToPeer([{ id: 'our-app' }, { id: 'other' }], bot));
});

test('入站提交和后查分支头分别留证，重放不改写，查不到不猜', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    let head = 'b'.repeat(40);
    const log = new SourceEvents(db, async repo => {
      if (repo === 'team/two') throw new Error('离线');
      return { commit: { sha: head } };
    });
    const message = { event: 'original-event', source: 'github', at: new Date().toISOString() } as const;
    const targets = ['team/one', 'team/two'].map(repository => ({ repository, branch: 'main' }));
    const inFlight = log.capture('store', message, targets, { repository: 'team/one', sha: 'a'.repeat(40) });
    assert.deepEqual(log.recent('store')[0]?.evidence?.map(row => row.basis), ['comment', 'unknown', 'unknown']);
    await inFlight;
    head = 'c'.repeat(40);
    await log.capture('store', message, targets);
    const rows = log.recent('store');
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0]!.evidence?.map(x => [x.basis, x.sha]), [
      ['comment', 'a'.repeat(40)], ['observed', 'b'.repeat(40)], ['unknown', undefined],
    ]);
    assert.equal(log.recent('other').length, 0);
    assert.doesNotMatch(JSON.stringify(rows), /original-event/);
  } finally { db.close(); }
});

test('同职责候选按能力和负载选择，显式选择及职责冲突优先', () => {
  const rules = [{ function: 'review', agent: 'a', alternates: ['b', 'c'] }];
  const agent = (id: string) => ({ id, function: id === 'c' ? 'other' : 'review' }) as Agent;
  const cost = (a: Agent) => a.id === 'a' ? 3 : a.id === 'b' ? 1 : 0;
  assert.equal(selectProjectAgent(rules, {}, agent, cost)?.id, 'b');
  assert.equal(selectProjectAgent(rules, { explicit: 'a' }, agent, cost)?.id, 'a');
  assert.equal(selectProjectAgent(rules, {}, agent, () => Infinity), undefined);
  assert.equal(selectProjectAgent([...rules, { function: 'other', agent: 'c' }], {}, agent, cost), undefined);
});

test('门店知识概念匹配只在当前可读集合内重排，不把单一近义词当完整条件', () => {
  const items = ['门店推荐理由小屏换行', '小屏', '无关内容'].map((title, i) => ({ id: String(i), title } as KnowledgeEntry));
  assert.deepEqual(mergeRecall(items, '窄屏 折行', [], 5), [items[0]]);
  assert.deepEqual(mergeRecall(items.slice(1), '窄屏 折行', [items[0]!], 5), []);
});

test('从可见词项共现识别项目专有语义，拿走一份依据后不再扩展', () => {
  const entries = ['Aurora Ribbon Atlas', 'Aurora Atlas Ribbon', 'Atlas Ribbon', 'Jupiter'].map((title, i) =>
    ({ id: String(i), title, conditions: '', body: '' } as KnowledgeEntry));
  assert.ok(mergeRecall(entries, 'Aurora', entries.slice(0, 2), 5, true).includes(entries[2]!));
  assert.ok(!mergeRecall(entries.slice(1), 'Aurora', entries.slice(1, 2), 5, true).includes(entries[2]!));
  assert.ok(!mergeRecall(entries, 'Aurora', entries.slice(0, 2), 5).includes(entries[2]!));
});
