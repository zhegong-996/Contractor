import type { SuperAgentStore } from '../superagent-ports.ts';
import { key } from '../../upstream/superagent/src/core/index.ts';
import { WorkbenchError } from './errors.ts';
import type { projectDirectory } from './project-directory.ts';
import type { openDecisionWorkflow } from './decision-workflow.ts';
import type { HumanDecisions } from './human-decisions.ts';

export type ProjectInvite = { project: string; topic?: string; role: 'collaborator' | 'reader' };
type Scope = ProjectInvite & { direct: boolean };
type Join = Scope & { member: string; invitedBy: string; state: 'waiting' | 'approved' | 'declined' };

export function projectInvitations(store: SuperAgentStore, directory: ReturnType<typeof projectDirectory>,
  decisions: HumanDecisions, workflow: Pick<ReturnType<typeof openDecisionWorkflow>, 'askHuman' | 'closeDecision'>) {
  const { projectFor, projectById, topicsFor, maintain, member, account, canManageAccounts, addProjectMember } = directory;
  store.db.exec(`CREATE TABLE IF NOT EXISTS workbench_project_invitation (
    id TEXT PRIMARY KEY, member TEXT UNIQUE NOT NULL, value TEXT NOT NULL)`);
  const read = (id: string): Join | undefined => {
    const row = store.db.prepare('SELECT value FROM workbench_project_invitation WHERE id=?').get(id);
    return row && JSON.parse(String(row.value));
  };
  const choices = (actor: string) => Array.from(projectById.values()).filter(p => member(p, actor))
    .map(p => ({ id: p.id, title: p.title, direct: maintain(p, actor),
      topics: topicsFor(p).map(({ id, title }) => ({ id, title })) }));

  function validate(actor: string, username: string, request?: ProjectInvite, prior?: Scope) {
    if (!canManageAccounts(actor)) throw new WorkbenchError('邀请人已没有账号管理权限。', 403);
    // A login name present in preconfigured membership must never inherit those rights by being re-created.
    if (Array.from(projectById.values()).some(p => p.members.includes(username)))
      throw new WorkbenchError('该账号已关联项目，请先由管理员核对原身份。', 409);
    if (!request) return;
    const project = projectFor(request.project, actor);
    const direct = maintain(project, actor);
    if (prior && prior.direct !== direct) throw new WorkbenchError('项目权限有变化，请管理员重新生成邀请。', 409);
    if (!direct && !project.maintainers.some(id => maintain(project, id)))
      throw new WorkbenchError('暂时没有可处理申请的项目维护人。', 409);
    if (request.topic && !topicsFor(project).some(item => item.id === request.topic))
      throw new WorkbenchError('目标主题已不可用，请管理员重新选择。', 409);
    return { ...request, direct };
  }

  function join(actor: string, username: string, scope: Scope) {
    const project = projectFor(scope.project, actor);
    if (scope.direct) {
      addProjectMember(actor, scope.project, username, scope.role);
      return { project: scope.project, topic: scope.topic };
    }
    const row: Join = { ...scope, member: username, invitedBy: actor, state: 'waiting' };
    const id = key('invitation', scope.project, username);
    store.atomic(() => {
      store.db.prepare('INSERT INTO workbench_project_invitation VALUES (?,?,?)').run(id, username, JSON.stringify(row));
      if (!workflow.askHuman(project, { kind: 'membership', subject: id, title: '确认新成员的项目权限',
        detail: actor + ' 邀请 ' + username + ' 加入本项目 · ' + (scope.role === 'reader' ? '只读' : '协作') }))
        throw new WorkbenchError('暂时没有可处理申请的项目维护人。', 409);
    });
    return { pending: true };
  }

  function allowed(actor: string, subject: string) {
    const row = read(subject);
    const project = row && projectById.get(row.project);
    return !!row && !!project && row.state === 'waiting' && maintain(project, actor)
      && !project.members.includes(row.member) && !!account(row.member);
  }

  function resolve(actor: string, subject: string, approve: boolean) {
    const row = read(subject);
    if (!row || !allowed(actor, subject) || !decisions.subject('membership', subject).some(d => d.member === actor))
      throw new WorkbenchError('申请已处理或你不是当前负责人，请刷新待办。', 409);
    if (approve) addProjectMember(actor, row.project, row.member, row.role);
    store.atomic(() => {
      store.db.prepare('UPDATE workbench_project_invitation SET value=? WHERE id=?')
        .run(JSON.stringify({ ...row, state: approve ? 'approved' : 'declined', decidedBy: actor }), subject);
      workflow.closeDecision('membership', subject);
    });
    return { handled: true };
  }
  function home(actor: string): { joinStatus?: 'waiting' | 'declined'; joinTarget?: { project: string; topic?: string } } {
    const item = store.db.prepare('SELECT id FROM workbench_project_invitation WHERE member=?').get(actor);
    const row = item && read(String(item.id));
    if (!row) return {};
    const project = projectById.get(row.project);
    // Resolve only from current membership. The invitation cannot reveal a withdrawn project or stale topic.
    if (!project || !member(project, actor)) return row.state === 'approved' ? {} : { joinStatus: row.state };
    if (row.state !== 'approved') return {};
    const topic = row.topic && topicsFor(project).find(t => t.id === row.topic);
    return { joinTarget: { project: project.id, topic: topic ? topic.id : undefined } };
  }
  return { choices, validate, join, allowed, resolve, home };
}
