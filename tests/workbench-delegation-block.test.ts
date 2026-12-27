import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { executionReceipts } from '../src/workbench/execution-receipts.ts';
import { ReceiptJournal } from '../src/workbench/receipt-journal.ts';
import { parseResult } from '../src/workbench/execution/protocol.ts';
import { digest } from '../src/workbench/knowledge.ts';

test('历史单选提问不会卡住补交，丢失确认后只投影一次', () => {
  const db = new DatabaseSync(':memory:');
  const journal = new ReceiptJournal(db);
  let last: string | undefined;
  let applied = 0;
  const open = () => executionReceipts(journal, {
    runLease: () => ({ issued: last ? null : 1, last_issued: last ? 1 : null, last_result: last ?? null, last_answer: '[]' }),
    finish: (_run, _token, outcome) => {
      assert.equal(parseResult(outcome).outcome, 'nothing');
      assert.equal(outcome.ask, undefined);
      last = digest(outcome);
      throw new Error('模拟已持久化后断线');
    },
  }, (draft, answer) => {
    applied++;
    assert.equal(draft.blocked, 'delegation-rejected');
    assert.equal(answer.length, 1);
    journal.complete(draft, answer);
  }, () => true);
  const original = { outcome: 'done' as const, summary: '待委托' };
  const outcome = { ...original, ask: [{ title: '待核对', text: '待核对', options: ['继续'], key: 'delegation-scope-review' }] };
  assert.throws(() => parseResult(outcome));
  assert.throws(() => open().submit({ run: 7, attempt: 1, lane: 'x', issued: 1,
    model: { verification: 'legacy-unverified' }, outcome }, 'lease', original), /断线/);
  open().recover();
  assert.equal(open().replay(7, 'lease', original)?.rejected.length, 1);
  assert.equal(journal.pendingCount(), 0);
  assert.equal(applied, 1);
  db.close();
});

test('门店推荐理由 · 拒绝转委托不重派，整批回滚，重启仍可接续和结束子单', { timeout: 46000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'contractor-delegation-block-'));
  process.env.COLLAB_STATE_DIR = dir;
  await mkdir(path.join(dir, 'console'));
  const [{ openCollaboration }, { settingsSchema }, { ConsoleAuth }] = await Promise.all([
    import('../src/workbench/collaboration.ts'), import('../src/workbench/config.ts'), import('../src/console-auth.ts'),
  ]);
  const auth = new ConsoleAuth();
  await auth.ready();
  await auth.bootstrapOwner('product', 'fixture-password-only');
  const roles = ['summary', 'rules', 'proof'];
  const script = (role: string) => path.join(dir, role + '.mjs');
  const reply = (role: string, ...to: string[]) => {
    const events = to.map(fn => ({ id: fn, type: 'contractor.delegate', summary: '检查',
      detail: JSON.stringify({ function: fn, title: '小屏核对', request: '核对 280px' }) }));
    const body = to.length ? ['请求分工', '```agent-autoloop', JSON.stringify({ events }), '```'].join('\n') : '核对完毕';
    return writeFile(script(role), 'console.log(' + JSON.stringify(body) + ')');
  };
  const cfg = settingsSchema.parse({
    executionRuntime: 'contractor', workbenchPublicUrl: 'https://suite.example',
    projects: [{ id: 'store', title: '门店推荐理由', members: ['product'], maintainers: ['product'],
      dispatch: roles.map(id => ({ function: id, agent: id })),
      delegations: [{ from: 'summary', to: 'rules', maxChildren: 2, maxDepth: 1 },
        { from: 'rules', to: 'proof', maxChildren: 2, maxDepth: 1 }] }],
    functions: roles.map(id => ({ id, title: id })),
    agents: roles.map(id => ({ id, title: id, function: id, projects: ['store'], owner: 'product',
      kind: 'specialist', engine: 'command', command: [process.execPath, script(id)],
      execution: { kind: 'test', provider: 'fixture' }, active: true, capability: '只读核对', skill: '依据本工单资料' })),
  });
  await reply('summary', 'rules', 'proof');
  await reply('rules', 'proof');
  let work = await openCollaboration(cfg, auth);
  t.after(async () => { await work.close(); await rm(dir, { recursive: true, force: true }); });
  async function until<T>(fn: () => T | undefined | false) {
    for (let i = 0; i < 160; i++) { const result = fn(); if (result) return result; await delay(50); }
    assert.fail('未收到预期状态');
  }
  const start = (material: string[] = []) => {
    const request = work.start('product', { project: 'store', title: '门店推荐理由', request: '请核对小屏',
      priority: 'normal', agent: 'summary', material, nonce: randomUUID() });
    return until(() => work.resolveStart('product', request.trigger));
  };
  const get = (id: string) => work.detail('product', id);
  const blocked = async (id: string) => {
    await until(() => get(id).recovery?.kind === 'delegation-rejected');
    assert.equal(get(id).result, undefined);
    assert.equal(get(id).runs.length, 1);
    assert.equal(get(id).actions.resume, true);
    assert.deepEqual(work.needsYou('product').filter(d => d.ticket === id).map(d => d.kind), ['blocked']);
  };
  const mixed = await start();
  await blocked(mixed);
  await work.close();
  work = await openCollaboration(cfg, auth);
  await blocked(mixed);
  assert.match(get(mixed).report?.summary ?? '', /没有委托这项职责的权限/);
  await reply('summary');
  const request = { version: 1, nonce: randomUUID(), reason: '改为在原单自行核对' };
  const first = work.resume('product', mixed, request);
  assert.deepEqual(work.resume('product', mixed, request), first);
  const result = await until(() => get(mixed).result);
  assert.equal(get(mixed).runs.length, 2);
  assert.equal(result.text, '核对完毕');
  await assert.rejects(work.accept('product', mixed, 'd'.repeat(64), '', ''), { status: 409 });
  await work.accept('product', mixed, result.revision, '', '');
  assert.equal(get(mixed).work.accepted?.actor, 'product');
  await reply('summary', 'rules');
  const parent = await start();
  const proposal = await until(() => work.needsYou('product').find(row => row.ticket === parent && row.kind === 'intake'));
  const child = work.resolveIntake('product', proposal.subject, { action: 'create', agent: 'rules' }).ticket!;
  await blocked(child);
  assert.match(get(child).report?.summary ?? '', /委托层级/);
  work.stop('product', child);
  assert.equal(get(child).endReason, 'stopped');
  assert.equal(work.needsYou('product').some(row => row.ticket === child), false);
  const secret = work.addKnowledge('product', 'store', { title: '受限依据', body: '只供主单使用', kind: 'reference',
    conditions: '本测试', visibility: 'restricted' });
  const privateParent = await start([secret]);
  const grant = await until(() => get(privateParent).requests[0]);
  work.changeAccess('product', privateParent, grant.id, 'granted');
  await blocked(privateParent);
  assert.match(get(privateParent).report?.summary ?? '', /核准子任务/);
  assert.doesNotMatch(get(privateParent).report?.summary ?? '', /受限依据|只供主单使用/);
  assert.equal(work.overview('product').tickets.length, 4);
});
