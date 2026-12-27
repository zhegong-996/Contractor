import assert from 'node:assert/strict';
import test from 'node:test';
import { draftBelongsHere, writeStoredValue } from '../workbench/src/drafts.ts';

test('委托仅在发起它的项目与页面预检，确认后移除已提交草稿，不覆盖后续编辑', () => {
  const prior = { project: 'store', origin: '#/store/chat/screen' };
  assert.equal(draftBelongsHere(prior, 'store', prior.origin), true);
  assert.equal(draftBelongsHere(prior, 'catalog', prior.origin), false);
  assert.equal(draftBelongsHere(prior, 'store', '#/store/chat/other'), false);
  const initial = { request: '检查 280px' };
  const later = { request: '补测两档' };
  const writing = { primary: initial, other: later };
  assert.deepEqual(writeStoredValue(writing, 'primary', undefined, initial), { other: later });
  assert.equal(writeStoredValue(writing, 'other', undefined, initial), writing);
});

test('回执只清理已发送的那份草稿，编辑、切换主题和退出后都不丢内容', () => {
  const first = { text: '第一条', nonce: '1' };
  const next = { text: '第二条', nonce: '2' };
  const blank = { text: '', nonce: '3' };
  const before = { topic: first, personal: next };
  assert.deepEqual(writeStoredValue(before, 'topic', blank, first), { topic: blank, personal: next });
  const edited = writeStoredValue(before, 'topic', next);
  assert.equal(writeStoredValue(edited, 'topic', blank, first), edited);
  const expired = {};
  assert.equal(writeStoredValue(expired, 'topic', blank, first), expired);
});
