import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decisionRoute, recentDestination } from '../workbench/src/navigation.ts';
import { availableConsultants } from '../workbench/src/consultation-summary.ts';

test('入门、工作台和待办按同一决定进入对应工单版本，审批留在待办', () => {
  const item = { project: 'store', ticket: 'screen', id: 'f'.repeat(32), acceptanceRevision: 'b'.repeat(64) };
  assert.equal(decisionRoute({ ...item, kind: 'acceptance' }, 'store'),
    '#/store/work/screen?tab=verification&fromInbox=store&decision=' + item.id + '&review=' + item.acceptanceRevision);
  assert.equal(decisionRoute({ ...item, kind: 'membership' }, 'store'), undefined);
  assert.equal(decisionRoute({ ...item, kind: 'access', acceptanceRevision: undefined }, 'other'),
    '#/store/work/screen?tab=context&fromInbox=other&decision=' + item.id);
});

test('会话标题、上下文和输入区只列出本主题、本项目且允许本人咨询的 Agent', () => {
  const project = { id: 'store', mayDispatch: true };
  const agents = [
    { id: 'rules', activeProjects: ['store'] }, { id: 'design', activeProjects: ['another'] },
    { id: 'outside', activeProjects: ['store'] },
  ];
  const registered = ['rules', 'design'];
  assert.deepEqual(availableConsultants(agents, project, registered), [agents[0]]);
  assert.deepEqual(availableConsultants(agents, { ...project, mayDispatch: false }, registered), []);
  assert.deepEqual(availableConsultants(agents, project, []), []);
  assert.deepEqual(availableConsultants(agents, { ...project, id: 'another' }, registered), [agents[1]]);
});

test('继续上次只解析当前可见的项目、工单、主题，私聊不暴露标题和正文', () => {
  const projects = [{ id: 'store', title: '门店推荐理由', topics: [{ id: 'screen', title: '小屏验收' }] }];
  const ticket = { id: 'current', title: '280px', work: { project: 'store' } };
  const point = { view: 'ticket' as const, project: 'store', item: 'current' };
  assert.equal(recentDestination(point, projects, [ticket])?.href, '#/store/work/current');
  assert.equal(recentDestination(point, projects, [{ ...ticket, title: '新标题' }])?.title, '新标题');
  assert.equal(recentDestination(point, projects, [{ ...ticket, materialHidden: true }]), undefined);
  assert.equal(recentDestination(point, projects, [{ ...ticket, work: { project: 'elsewhere' } }]), undefined);
  assert.equal(recentDestination(point, [], [ticket]), undefined);
  assert.equal(recentDestination(point, projects, []), undefined);
  const topic = { ...point, view: 'discussion' as const, item: 'screen' };
  assert.equal(recentDestination(topic, projects, [])?.href, '#/store/chat/screen');
  assert.equal(recentDestination(topic, [{ ...projects[0]!, topics: [] }], []), undefined);
  assert.equal(recentDestination({ ...point, view: 'personal', item: '../another' }, projects, []), undefined);
  assert.equal(recentDestination({ ...point, view: 'personal', item: 'a'.repeat(32) }, projects, [])?.title, '个人会话');
});
