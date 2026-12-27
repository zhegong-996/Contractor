import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { openRoutines } from '../src/workbench/routines.ts';
import { openProjectPlans, projectPlansSchema } from '../src/workbench/project-plans.ts';
import { exportProjectTemplate, materializeTemplate, projectTemplateSchema, type ProjectTemplate } from '../src/workbench/project-templates.ts';
import type { Project } from '../src/workbench/config.ts';

const source = {
  id: 'project-store', title: '门店推荐理由', parent: 'project-parent', members: ['owner', 'dev'],
  maintainers: ['owner'], relatedProjects: [], delegations: [], dispatch: [], responsibilities: [],
  topics: [{ id: 'topic-main', title: '小屏验收' }, { id: 'topic-child', title: '长文本换行', parent: 'topic-main' }],
  resources: [],
  goals: [{ id: 'goal-1', title: '三档视口验收', done: false }],
  routines: [{ id: 'routine-1', title: '每周核对', cron: '0 9 * * 1', actor: 'dev',
    action: { kind: 'consultation', topic: 'topic-main', text: '核对现行规则', agent: 'wrap-codex' } },
  { id: 'routine-2', title: '开下一版', cron: '0 8 * * 1', actor: 'dev',
    action: { kind: 'next-version', ticket: 'ticket-old', reason: '复核' } }],
  approvals: [{ id: 'stage-dev', title: '研发确认', members: ['owner', 'dev'], requireAll: false }],
  modelRoutes: [{ purpose: 'execution', agent: 'wrap-codex', models: ['codex-a'] }],
} as unknown as Project;

test('模板导出不含成员与凭据字段，导入时换成导入者并重编号主题', () => {
  const exported = exportProjectTemplate(source);
  const parsed = projectTemplateSchema.parse(exported);
  assert.equal(parsed.kind, 'contractor-project-template');
  assert.equal('members' in parsed, false);
  assert.equal('resources' in parsed, false);
  assert.ok(exported.approvals?.every(stage => !('members' in stage)));
  assert.ok(exported.routines.every(routine => !('actor' in routine)));
  assert.equal(exported.routines.length, 1);
  assert.ok(!JSON.stringify(exported).includes('ticket-old'));
  assert.deepEqual(parsed.topics.map(topic => topic.title), ['小屏验收', '长文本换行']);
  assert.equal(parsed.topics[1].parent, 'topic-main');
  const result = materializeTemplate(parsed, 'new-owner', new Set(['wrap-codex']), 'project-new');
  assert.ok(result.topics[0]?.id.startsWith('topic-new-'));
  assert.ok(!result.topics[0]?.id.includes('--'), '主题标识不带连续连字符');
  assert.equal(result.topics[1]?.parent, result.topics[0]?.id);
  assert.deepEqual(result.routines.map(routine => routine.actor), ['new-owner'], 'next-version 例行任务被丢弃');
  assert.deepEqual(result.approvals?.map(stage => stage.members), [['new-owner']]);
  assert.deepEqual(result.modelRoutes?.map(route => route.agent), ['wrap-codex']);
});

test('排程启用以前的时点不补跑，暂停或重新启用不误派，改目标不会移动补跑边界', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const project = { ...source, routines: [] } as Project;
  const plans = openProjectPlans({ db }, [project]);
  const now = Date.now();
  const row = source.routines[0]!;
  const change = (paused: boolean) => {
    const parsed = projectPlansSchema.parse({ ...plans.current(project), routines: [{ ...row, paused }] });
    plans.save(project, plans.next(project, parsed));
    return project.routines[0]!;
  };
  const active = change(false);
  assert.equal(plans.activeAt(project, active, now - 60_000), false);
  assert.equal(plans.activeAt(project, active, Date.now() + 60_000), true);
  assert.equal(plans.activeAt(project, change(true), Date.now() + 60_000), false);
  const restored = change(false);
  assert.equal(plans.activeAt(project, restored, now - 60_000), false);
  const next = openProjectPlans({ db }, [project]);
  assert.equal(next.activeAt(project, project.routines[0]!, now - 60_000), false);
  db.prepare('UPDATE workbench_routine_activation SET enabled_after=?').run(now - 120_000);
  next.save(project, next.next(project, { ...next.current(project), goals: [] }));
  assert.equal(next.activeAt(project, restored, now - 60_000), true);
});

test('相同模板的例行任务按项目查重，旧回执可追溯且重启不重派', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const a = { ...source, id: 'store-a' }, b = { ...source, id: 'store-b' };
  db.exec('CREATE TABLE workbench_audit(ticket TEXT,kind TEXT,value TEXT)');
  const first = openRoutines({ db });
  const plans = openProjectPlans({ db }, [a, b]);
  const id = source.routines[0].id;
  const historical = db.prepare('INSERT INTO workbench_routine_runs VALUES (?,?,?)');
  historical.run(id, 10, '2026-01-01');
  historical.run(id, 20, '2026-01-02');
  db.prepare('INSERT INTO workbench_audit VALUES (?,?,?)')
    .run(a.id, 'routine.ran', JSON.stringify({ routine: id, occurrence: 10 }));
  first.mark(a.id, id, 30);
  assert.equal(first.ran(b.id, id, 30), false);
  assert.equal(plans.runs(b).length, 0);
  const second = openRoutines({ db });
  assert.equal(second.ran(a.id, id, 10), true);
  assert.equal(second.ran(b.id, id, 10), false);
  assert.equal(second.ran(b.id, id, 20), true, '旧回执没有可信归属时先阻止重复执行');
  assert.equal(plans.runs(b).length, 0);
  second.mark(b.id, id, 30);
  second.mark(b.id, id, 30);
  assert.equal(openRoutines({ db }).ran(b.id, id, 30), true);
  assert.deepEqual(plans.runs(b).map(row => [row.routine, row.last]), [[id, 30]]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM workbench_routine_runs WHERE occurrence=30').get()!.n, 2);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM workbench_routine_runs WHERE routine=?').get(id)!.n, 2);
});

test('模板导入丢弃当前部署不存在的模型路线与外部工单例行任务', () => {
  const template: ProjectTemplate = {
    kind: 'contractor-project-template', version: 1, title: '模板',
    goals: [{ id: 'goal-a', title: '目标' }],
    topics: [{ id: 'topic-a', title: '主题' }],
    routines: [{ id: 'routine-x', title: '开下一版', cron: '0 8 * * 1', actor: 'dev',
      action: { kind: 'next-version', ticket: 'ticket-elsewhere', reason: '复核' } },
    { id: 'routine-y', title: '例行工单', cron: '0 9 * * 1', actor: 'dev',
      action: { kind: 'ticket', title: '例行核对', request: '核对', topic: 'topic-a', agent: 'missing-agent' } }],
    modelRoutes: [{ purpose: 'execution', agent: 'missing-agent', models: ['unknown'] },
      { purpose: 'execution', agent: 'router', models: ['sum'] }],
  };
  const result = materializeTemplate(template, 'actor', new Set(['router']), 'project-fresh');
  assert.deepEqual(result.routines.map(routine => routine.id), ['routine-y']);
  assert.equal(result.routines[0]?.action.kind, 'ticket');
  assert.ok(result.routines[0]?.paused);
  assert.equal(result.routines[0]?.action.agent, 'missing-agent', '原 Agent 不可用时不能静默改派');
  assert.deepEqual(result.modelRoutes, [{ purpose: 'execution', agent: 'router', models: ['sum'] }]);
  assert.deepEqual(result.goals, [{ id: 'goal-a', title: '目标', done: false }]);
});
