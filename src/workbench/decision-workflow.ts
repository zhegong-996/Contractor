import type { Project } from './config.ts';
import type { HumanDecision, HumanDecisionKind, HumanDecisions } from './human-decisions.ts';

type DecisionRequest = Omit<Parameters<HumanDecisions['open']>[0], 'member' | 'project'>;

export function openDecisionWorkflow(decisions: HumanDecisions, ports: {
  owner: (project: Project) => string | undefined;
  mayStart: (project: Project, actor: string) => boolean;
  decisionAllowed: (decision: HumanDecision, actor: string) => boolean;
}) {
  function askHuman(project: Project, input: DecisionRequest, recipient = ports.owner(project), previous?: string) {
    if (!recipient || !ports.mayStart(project, recipient)) return;
    const target = { ...input, project: project.id, member: recipient };
    if (input.kind === 'approval' || input.kind === 'acceptance') {
      const prior = decisions.lastReview(target);
      if (prior && !prior.closedAt) return { decision: prior };
      previous = prior?.id ?? previous;
    }
    const decision = decisions.open(target, previous);
    return { decision };
  }

  function closeHumanDecision(decision: HumanDecision) {
    decisions.close(decision);
  }

  function closeDecision(kind: HumanDecisionKind, subject: string) {
    for (const decision of decisions.subject(kind, subject)) closeHumanDecision(decision);
  }

  function reconcileProjectDecisions(project: Project, previous: string, successor = ports.owner(project)) {
    for (const decision of decisions.pending(previous)) {
      if (decision.project !== project.id || ports.decisionAllowed(decision, previous)) continue;
      closeHumanDecision(decision);
      if (!successor || !ports.decisionAllowed({ ...decision, member: successor }, successor)) continue;
      if (decisions.subject(decision.kind, decision.subject).some(item => item.member === successor)) continue;
      const { id, kind, subject, title, detail, ticket, card } = decision;
      askHuman(project, { kind, subject, title, detail, ticket, card }, successor, id);
    }
  }

  return { askHuman, closeHumanDecision, closeDecision, reconcileProjectDecisions };
}
