import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

test('会签只关闭本人待办，下一阶段和新版独立，重启补回遗漏审批，审批不能代替验收', { timeout: 45_000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'contractor-approval-'));
  process.env.COLLAB_STATE_DIR = dir;
  await mkdir(path.join(dir, 'console'));
  const fixture = path.join(dir, 'review.mjs');
  await writeFile(fixture, "console.log('门店推荐理由核对完成，最小宽度 280px')");
  const [{ openCollaboration }, { settingsSchema }, { ConsoleAuth }] = await Promise.all([
    import('../src/workbench/collaboration.ts'), import('../src/workbench/config.ts'), import('../src/console-auth.ts'),
  ]);
  const auth = new ConsoleAuth();
  await auth.ready();
  await auth.bootstrapOwner('product', 'test-only-password');
  for (const name of ['tester', 'engineer', 'lead']) await auth.createAccount(name, 'test-only-password', 'operator', 'product');
  const config = settingsSchema.parse({ executionRuntime: 'contractor', projects: [{
    id: 'store', title: '门店推荐理由', members: ['product', 'tester', 'engineer', 'lead'], maintainers: ['lead'],
    approvals: [{ id: 'pair', title: '双人核对', requireAll: true, members: ['tester', 'engineer'] },
      { id: 'risk', title: '风险核对', members: ['engineer', 'lead'] }],
  }], functions: [{ id: 'review', title: '核对' }], agents: [{
    id: 'rules', title: '验收规则', kind: 'personal', owner: 'tester', function: 'review', projects: ['store'],
    execution: { kind: 'test', provider: 'fixture' }, engine: 'command', command: [process.execPath, fixture, '{prompt}'],
    skill: '核对', capability: '小屏检查', active: true,
  }] });
  let work = await openCollaboration(config, auth);
  t.after(async () => { await work.close(); await rm(dir, { recursive: true, force: true }); });
  async function wait<T>(get: () => T | undefined): Promise<T> {
    for (let i = 0; i < 150; i++) { const value = get(); if (value) return value; await delay(100); }
    assert.fail('没有收到本版工单或成果');
  }
  const input = work.start('product', { project: 'store', agent: 'rules', title: '门店推荐理由',
    request: '核对推荐理由', material: [], nonce: randomUUID(), priority: 'normal' });
  const id = await wait(() => work.resolveStart('product', input.trigger) ?? undefined);
  const detail = () => work.detail('product', id);
  const inbox = (actor: string, kind = 'approval') => work.needsYou(actor).filter(d => d.ticket === id && d.kind === kind);
  const v1 = await wait(() => detail().result);
  const first = { revision: v1.revision, stage: 0, note: '核对第一版' };
  assert.equal(inbox('product', 'acceptance').length, 0);
  assert.equal(inbox('engineer').length, 1);
  assert.equal(inbox('tester').length, 1);
  const remaining = inbox('engineer')[0]!;
  assert.throws(() => work.approveTicket('lead', id, first), { status: 409 });
  work.approveTicket('tester', id, first);
  assert.equal(inbox('tester').length, 0);
  assert.deepEqual(inbox('engineer').map(d => d.id), [remaining.id]);
  assert.deepEqual(detail().recovery?.owners, ['engineer']);
  assert.throws(() => work.approveTicket('tester', id, first), { status: 409 });
  await assert.rejects(work.accept('product', id, first.revision, '', ''), { status: 409 });
  await work.close();
  // Reproduce a legacy stage that lost the other signer's decision.
  const db = new DatabaseSync(path.join(dir, 'orchestrator.sqlite'));
  db.prepare("UPDATE workbench_human_decision SET closed_at=?,value=json_set(value,'$.closedAt',?) WHERE id=?")
    .run(remaining.openedAt, remaining.openedAt, remaining.id);
  db.close();
  work = await openCollaboration(config, auth);
  assert.equal(inbox('tester').length, 0);
  assert.equal(inbox('engineer').length, 1);
  const seen = new Set([remaining.id]);
  for (let count = 0; count < 2; count++) {
    const before = inbox('engineer')[0]!.id;
    assert(!seen.has(before));
    seen.add(before);
    work.setProjectMemberRole('lead', 'store', 'engineer', 'reader');
    assert.equal(inbox('engineer').length, 0);
    assert.throws(() => work.approveTicket('engineer', id, first), { status: 409 });
    work.setProjectMemberRole('lead', 'store', 'engineer', 'collaborator');
    assert.equal(inbox('engineer').length, 1);
    assert(!seen.has(inbox('engineer')[0]!.id));
  }
  work.approveTicket('engineer', id, first);
  assert.equal(inbox('lead').length, 1);
  assert.equal(inbox('engineer').length, 1);
  assert.throws(() => work.approveTicket('engineer', id, first), { status: 409 });
  work.approveTicket('lead', id, { ...first, stage: 1 });
  assert.equal(inbox('engineer').length, 0);
  assert.equal(inbox('product', 'acceptance').length, 1);
  assert.ok(!detail().work.accepted);
  // The deliverable revision is unchanged by delegation. A transfer back to
  // the original owner must not silently reactivate a form left open earlier.
  const opened = detail().reviewStamp;
  assert.ok(opened);
  const transfer = { revision: first.revision, previous: 'product', member: 'tester', reason: '核对窄屏', reviewStamp: opened };
  work.transferAcceptance('lead', id, transfer);
  work.transferAcceptance('lead', id, transfer);
  assert.equal(inbox('tester', 'acceptance').length, 1);
  work.transferAcceptance('lead', id, { ...transfer, previous: 'tester', member: 'product', reviewStamp: detail().reviewStamp });
  assert.equal(detail().acceptanceOwner, 'product');
  assert.notEqual(detail().reviewStamp, opened);
  assert.throws(() => work.transferAcceptance('lead', id, transfer), { status: 409 });
  const edit = { revision: first.revision, reason: '补充 320px 和 360px', reviewStamp: detail().reviewStamp };
  assert.throws(() => work.revise('product', id, { ...edit, reviewStamp: opened }), { status: 409 });
  assert.deepEqual(work.revise('product', id, edit), { version: 2 });
  assert.deepEqual(work.revise('product', id, edit), { version: 2 });
  assert.throws(() => work.revise('product', id, { ...edit, reason: '另一个窗口提出的新要求' }), { status: 409 });
  assert.throws(() => work.revise('product', id, { ...edit, material: [] }), { status: 409 });
  const v2 = await wait(() => { const r = detail().result; return r && r.revision !== first.revision ? r : undefined; });
  assert.ok(!detail().actions.accept);
  assert.equal(detail().approval?.history.length, 0);
  assert.equal(detail().versions.find(item => item.revision === first.revision)?.reviews[0]?.approvals?.history.length, 3);
  assert.equal(JSON.stringify(detail().versions).includes('requestKey'), false);
  assert.equal(inbox('product', 'acceptance').length, 0);
  assert.throws(() => work.approveTicket('tester', id, first), { status: 409 });
  await assert.rejects(work.accept('product', id, v2.revision, '', ''), { status: 409 });
  const second = { revision: v2.revision, stage: 0 };
  work.approveTicket('engineer', id, second);
  work.approveTicket('tester', id, second);
  work.approveTicket('engineer', id, { ...second, stage: 1 });
  assert.ok(detail().actions.accept);
  const firstReceipt = inbox('product', 'acceptance')[0]!.id;
  work.setProjectMemberRole('lead', 'store', 'product', 'reader');
  assert.equal(inbox('product', 'acceptance').length, 0);
  await assert.rejects(work.accept('product', id, second.revision, '', ''), { status: 403 });
  work.setProjectMemberRole('lead', 'store', 'product', 'collaborator');
  assert.equal(inbox('product', 'acceptance').length, 1);
  assert.notEqual(inbox('product', 'acceptance')[0]!.id, firstReceipt);
  const beforeAcceptance = detail().reviewStamp;
  await work.accept('product', id, second.revision, '', '');
  assert.notEqual(detail().reviewStamp, beforeAcceptance);
  for (const kind of ['rejected', 'continued'] as const) {
    assert.throws(() => work.revise('product', id, { revision: second.revision, kind, reason: '旧表单', reviewStamp: beforeAcceptance }), { status: 409 });
  }
  assert.equal(detail().work.version, 2);
  await work.close();
  work = await openCollaboration(config, auth);
  assert.equal(detail().work.accepted?.revision, second.revision);
  assert.deepEqual(work.revise('product', id, edit), { version: 2 });
  assert.equal(detail().runs.length, 2);
  assert.ok(!inbox('tester').length && !inbox('engineer').length && !inbox('lead').length);
  assert.equal(inbox('product', 'acceptance').length, 0);
});
