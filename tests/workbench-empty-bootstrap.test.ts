import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { consultationTarget } from '../workbench/src/device-choice.ts';

test('新工作台不预置业务项目，可从空状态创建第一个项目', async t => {
  const state = await mkdtemp(path.join(os.tmpdir(), 'contractor-empty-bootstrap-'));
  process.env.COLLAB_STATE_DIR = state;
  process.env.COLLAB_ALLOW_TMP_STATE = '1';
  const [{ settingsSchema }, { openCollaboration }, { ConsoleAuth }] = await Promise.all([
    import('../src/workbench/config.ts'),
    import('../src/workbench/collaboration.ts'),
    import('../src/console-auth.ts'),
  ]);
  const fixture = JSON.parse(await readFile(new URL('../fixtures/workbench.example.json', import.meta.url), 'utf8'));
  const config = settingsSchema.parse(fixture);
  assert.deepEqual(config.projects, []);
  assert.deepEqual(config.functions, []);
  assert.deepEqual(config.agents, []);
  assert.deepEqual(settingsSchema.parse({}).projects, [], '省略项目时应从空状态启动');

  const runner = settingsSchema.parse(JSON.parse(await readFile(new URL('../fixtures/workbench.runner.example.json', import.meta.url), 'utf8')));
  assert.deepEqual(runner.projects, []);

  const auth = new ConsoleAuth();
  await auth.ready();
  await auth.bootstrapOwner('product', 'only-for-unit-test');
  const work = await openCollaboration(runner, auth);
  t.after(async () => {
    await work.close();
    await rm(state, { recursive: true, force: true });
  });

  const empty = work.overview('product');
  assert.deepEqual(empty.projects, []);
  assert.equal(empty.canCreateProject, true);

  const created = work.createProject('product', { nonce: 'first-project', title: '第一个项目', firstTopic: '开始使用' });
  assert.equal(work.overview('product').agents.length, 0);
  const intention = { project: created.id, title: '门店推荐理由', request: '核对小屏需求', material: [],
    priority: 'normal' as const, nonce: 'first-request', agent: 'auto' };
  const firstCheck = await work.dispatchReadiness('product', created.id, { agent: 'auto' });
  assert.equal(firstCheck.state, 'waiting');
  assert.ok(firstCheck.issues.some(issue => issue.kind === 'routing' && issue.owner === 'product'));
  const pending = work.start('product', intention);
  assert.equal(pending.pending, true);
  assert.deepEqual(work.start('product', intention), pending);
  assert.equal(work.overview('product').tickets.length, 0, '无人可接时不生成执行工单');
  assert.throws(() => work.resolveIntake('product', pending.trigger, { action: 'create', agent: 'first-review' }));
  assert.equal(work.needsYou('product').filter(row => row.subject === pending.trigger).length, 1);
  work.addProjectAgent('product', created.id, 'first-review');
  const overview = work.overview('product');
  assert.deepEqual(overview.agents.map(agent => agent.projects), [[created.id]]);
  assert.deepEqual(overview.projects.map(project => project.id), [created.id]);
  assert.deepEqual(overview.projects[0]?.topics.map(topic => topic.title), ['开始使用']);

  const lists = () => ({ devices: { data: work.projectDevices('product', created.id), error: null },
    routes: { data: work.projectDeviceRoutes('product', created.id), error: null } });
  const agent = overview.agents[0]!;
  const noDevice = consultationTarget(lists(), agent, '');
  assert.ok(noDevice.unavailable && noDevice.blocked && !noDevice.choices.length);
  const missing = await work.dispatchReadiness('product', created.id, { agent: agent.id });
  assert.ok(missing.issues.some(issue => issue.kind === 'device' && issue.owner === 'product' && issue.reason.includes('我的 Worker')));
  const assign = (device?: string) => work.resolveIntake('product', pending.trigger, { action: 'create', agent: 'first-review', device });
  assert.throws(() => assign(), { status: 409 });
  const register = (name: string) => work.pairDevice(work.issueDevicePair('product', created.id, 'first-review', true).code, name, true);
  const first = register('本地模拟 A');
  const auto = consultationTarget(lists(), agent, '');
  assert.ok(!auto.blocked && !auto.choices.length && auto.deviceLabel?.includes('本地模拟 A'));
  const lost = consultationTarget(lists(), agent, 'removed');
  assert.ok(lost.blocked && lost.choices[0]?.disabled && lost.choices.some(choice => choice.id === first.id));
  assert.ok(consultationTarget({ ...lists(), devices: { data: undefined, error: new Error() } }, agent, '').retry);
  const second = register('本地模拟 B');
  const pick = consultationTarget(lists(), agent, '');
  assert.ok(pick.blocked && !pick.unavailable);
  assert.deepEqual(pick.choices.filter(choice => !choice.disabled).map(choice => choice.id).sort(), [first.id, second.id].sort());
  assert.equal(consultationTarget(lists(), agent, second.id).blocked, false);
  assert.throws(() => assign(), { status: 409 });
  assert.throws(() => assign('not-allowed'), { status: 409 });
  assert.equal(work.overview('product').tickets.length, 0);
  const selected = assign(second.id);
  assert.ok(selected.ticket);
  assert.deepEqual(assign(first.id), selected);
  assert.equal(work.detail('product', selected.ticket).device?.id, second.id);
  assert.equal(work.start('product', intention).ticket, selected.ticket);
  assert.equal(work.overview('product').tickets.length, 1);
  assert.equal(work.needsYou('product').filter(row => row.subject === pending.trigger).length, 0);
  work.createTopic('product', created.id, { id: 'mobile', title: '小屏展示', parent: created.topic });
  work.setTopicContacts('product', created.id, 'mobile', ['first-review']);
  const plans = work.projectPlansView('product', created.id);
  assert.ok(plans.consultations.some(item => item.topic === 'mobile' && item.agents.some(row => row.agent === 'first-review')));
  const schedule = { id: 'check-width', actor: 'product', cron: '0 9 * * 1', title: '核对小屏' };
  const next = work.setProjectPlans('product', created.id, { revision: plans.revision, goals: [], routines: [
    { ...schedule, action: { kind: 'ticket', topic: 'mobile', title: '三档核验', request: '核对三档宽度' } },
    { ...schedule, id: 'review', action: { kind: 'consultation', topic: 'mobile', text: '是否完整？', agent: 'first-review' } },
  ] });
  assert.throws(() => work.setProjectPlans('product', created.id, { revision: next.revision, goals: [], routines: [
    { ...schedule, action: { kind: 'consultation', topic: 'mobile', text: '是否完整？', agent: 'unavailable' } },
  ] }), { status: 409 });
  const template = work.exportProjectTemplate('product', created.id);
  const input = { nonce: 'import-project', title: '门店推荐理由', firstTopic: '本次交付', template };
  const imported = work.createProject('product', input);
  const topics = work.overview('product').projects.find(p => p.id === imported.id)!.topics;
  assert.deepEqual(topics.map(t => t.title), ['本次交付', '开始使用', '小屏展示']);
  assert.equal(topics[2].parent, topics[1].id);
  assert.notEqual(topics[2].id, 'mobile');
  assert.ok(work.projectPlansView('product', imported.id).routines.every(row =>
    row.action.kind !== 'next-version' && row.action.topic === topics[2].id));
  const copy = work.projectPlansView('product', imported.id);
  const originalTicket = selected.ticket;
  assert.throws(() => work.setProjectPlans('product', imported.id, { revision: copy.revision, goals: [], routines: [
    { ...schedule, action: { kind: 'next-version', ticket: originalTicket, reason: '不能操作其他项目' } },
  ] }), { status: 409 });
  assert.ok(copy.routines.every(row => row.paused), '导入项目不继承原项目执行许可');
  const updated = work.setProjectPlans('product', imported.id, { revision: copy.revision,
    goals: [{ id: 'readable', title: '三档小屏可读', done: false }], routines: copy.routines });
  assert.equal(updated.goals[0]!.title, '三档小屏可读');
  assert.throws(() => work.setProjectPlans('product', imported.id, { revision: updated.revision, goals: updated.goals,
    routines: updated.routines.map(row => ({ ...row, paused: false })) }), { status: 409, message: /咨询/ });
  work.addProjectAgent('product', imported.id, 'first-review');
  work.setTopicContacts('product', imported.id, topics[2]!.id, ['first-review']);
  const enabled = work.setProjectPlans('product', imported.id, { revision: updated.revision, goals: updated.goals,
    routines: updated.routines.map(row => ({ ...row, paused: false })) });
  assert.equal(enabled.routines.filter(row => !row.paused).length, 2);
  // Losing execution rights must not lock unrelated goals or silently resume a paid schedule.
  await auth.createAccount('planner', 'only-for-unit-test', 'operator', 'product');
  work.addProjectMember('product', imported.id, 'planner');
  const reassign = (view: typeof enabled, name: string) => work.setProjectPlans('product', imported.id, {
    revision: view.revision, goals: view.goals, routines: view.routines.map((item, i) =>
      i === 0 ? { ...item, actor: name, paused: false } : item) });
  const assigned = reassign(enabled, 'planner');
  work.setProjectMemberRole('product', imported.id, 'planner', 'reader');
  const paused = work.projectPlansView('product', imported.id);
  assert.notEqual(paused.revision, assigned.revision);
  assert.ok(paused.routines[0]?.paused);
  assert.equal(paused.routines[1]?.paused, false);
  assert.throws(() => reassign(assigned, 'product'), { status: 409 });
  assert.throws(() => reassign(paused, 'planner'), { status: 409 });
  assert.throws(() => work.setProjectPlans('product', imported.id, {
    revision: paused.revision, goals: [], routines: [{ ...paused.routines[0]!, id: 'stale-actor' }] }), { status: 409 });
  const saved = work.setProjectPlans('product', imported.id, { revision: paused.revision,
    goals: [{ id: 'width', title: '门店推荐理由', done: true }], routines: paused.routines });
  assert.equal(saved.goals[0]?.done, true);
  work.setProjectMemberRole('product', imported.id, 'planner', 'collaborator');
  assert.ok(work.projectPlansView('product', imported.id).routines[0]?.paused);
  reassign(saved, 'planner');
  work.removeProjectMember('product', imported.id, 'planner');
  const removed = work.projectPlansView('product', imported.id);
  assert.ok(removed.routines[0]?.paused);
  assert.equal(reassign(removed, 'product').routines[0]?.actor, 'product');
  assert.equal(imported.topic, topics[0]?.id);
  assert.deepEqual(work.createProject('product', input), imported);
  assert.throws(() => work.createProject('product', { ...input, template: { ...template, goals: [{ id: 'new', title: '其他目标' }] } }), { status: 409 });
  assert.throws(() => work.createProject('product', { ...input, nonce: 'invalid-tree', template: {
    ...template, topics: [{ id: 'child', parent: 'missing', title: '失去上级的主题' }],
  } }), { status: 400 });
  assert.equal(work.overview('product').projects.length, 2);
});
