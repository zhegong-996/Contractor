import { key } from '../../upstream/superagent/src/core/index.ts';
import type { Project } from './config.ts';
import type { HumanDecisions } from './human-decisions.ts';
import type { openDecisionWorkflow } from './decision-workflow.ts';
import type { Work } from './work-types.ts';

export type WorkApprovals = NonNullable<Work['approvals']>;

export const approvalSubject = (ticket: string, revision: string, stage: number) => key('approval', ticket, revision, String(stage));

export function currentApprovalStage(project: Project, approvals: WorkApprovals) {
  return project.approvals?.[approvals.stage];
}

export function mayApprove(project: Project, approvals: WorkApprovals, actor: string) {
  const stage = currentApprovalStage(project, approvals);
  if (!stage || approvals.completedAt) return false;
  if (approvals.history.some(row => row.stage === approvals.stage && row.actor === actor)) return false;
  return stage.members.includes(actor);
}

export function approvalComplete(work: Work, project: Project, revision: string) {
  if (!project.approvals?.length) return true;
  return work.approvals?.revision === revision && !!work.approvals.completedAt;
}

// Reconcile the *members* of a stage, not just its shared subject. A unanimous
// stage can have more than one pending decision with that same subject.
export function syncApprovalDecisions(decisions: HumanDecisions, ask: ReturnType<typeof openDecisionWorkflow>['askHuman'],
  project: Project, ticket: string, version: number, approvals: WorkApprovals) {
  const stage = currentApprovalStage(project, approvals);
  const subject = approvalSubject(ticket, approvals.revision, approvals.stage);
  const remaining = new Set(stage?.members.filter(actor => mayApprove(project, approvals, actor)));
  for (const item of decisions.forTicket(ticket)) {
    if (item.kind !== 'approval') continue;
    if (item.subject !== subject || !remaining.delete(item.member)) decisions.close(item);
  }
  if (!stage) return;
  for (const actor of remaining) {
    const input = { kind: 'approval' as const, subject, ticket,
      title: '第 ' + version + ' 版等待审批 · ' + stage.title,
      detail: (stage.requireAll ? '本阶段需全部审批人同意。' : '本阶段任一审批人同意即可。')
        + (project.approvals?.[approvals.stage + 1] ? '通过后进入下一阶段。' : '通过后仍需单独验收。') };
    ask(project, input, actor);
  }
}

/** 记录一次同意并推进阶段；全部完成时写入 completedAt。调用方负责 saveWork。 */
export function approveStage(project: Project, approvals: WorkApprovals, actor: string, note?: string, at = new Date().toISOString()) {
  const stage = currentApprovalStage(project, approvals)!;
  if (!stage.members.includes(actor) || approvals.history.some(row => row.stage === approvals.stage && row.actor === actor))
    throw new Error('当前成员不在本阶段审批人内或已审批。');
  approvals.history.push({ stage: approvals.stage, actor, at, ...(note ? { note } : {}) });
  const decided = stage.requireAll
    ? stage.members.every(member => approvals.history.some(row => row.stage === approvals.stage && row.actor === member))
    : true;
  if (decided) {
    approvals.stage += 1;
    if (approvals.stage >= (project.approvals?.length ?? 0)) approvals.completedAt = at;
  }
  return approvals;
}
