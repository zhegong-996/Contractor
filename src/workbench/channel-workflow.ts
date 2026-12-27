import type { Trigger } from '../../upstream/superagent/src/core/index.ts';
import { sensitiveText } from './sensitive-text.ts';
import type { SuperAgentStore } from '../superagent-ports.ts';
import { messageRef, type ChannelLinks, type ChannelRef, type ChannelRequest, type PendingRequest } from './channel-links.ts';
import type { SourceEvents } from './source-events.ts';
import type { Project } from './config.ts';
import { requireValue, WorkbenchError } from './errors.ts';
import { digest } from './knowledge.ts';
import type { ProjectTopic } from './project-resources.ts';
import type { IntakeDecision, Start, Work } from './work-types.ts';

type ChannelPorts = {
  sourceEvents: SourceEvents;
  projectById: ReadonlyMap<string, Project>;
  workOf: (id: string) => Work | undefined;
  projectFor: (id: string, actor: string) => Project;
  member: (project: Project, actor: string) => boolean;
  mayStart: (project: Project, actor: string) => boolean;
  maintain: (project: Project, actor: string) => boolean;
  relatedProjects: (from: Project, to: Project) => boolean;
  topicsFor: (project: Project) => ProjectTopic[];
  executionDecider: (project: Project, work: Work) => string | undefined;
  routingMatch: (project: Project, actor: string, refs: ChannelRef[], explicit?: string) => { ticket?: string; reason?: string };
  mayLinkWork: (project: Project, actor: string, id: string) => boolean;
  linkOrigin: (reference: ChannelRef, ticket: string) => void;
  start: (actor: string, input: Start, event: Trigger, immediate: true) => { ticket?: string };
  selectAgent: (project: Project, topic: string | undefined, agent: string) => unknown;
  reply: (actor: string, id: string, input: { card: number; nonce: string; choice?: number; text?: string }, source?: Trigger) => void;
  askHuman: (project: Project, input: { kind: 'channel'; subject: string; title: string; detail: string }) => unknown;
  closeDecision: (kind: 'channel', subject: string) => void;
  audit: (id: string, kind: string, data: object) => void;
};

export function openChannelWorkflow(store: Pick<SuperAgentStore, 'atomic'>, links: ChannelLinks, ports: ChannelPorts) {
  const { projectById, workOf, projectFor, member, mayStart, maintain, relatedProjects, topicsFor,
    executionDecider, routingMatch, mayLinkWork, linkOrigin, start, selectAgent,
    reply, askHuman, closeDecision, audit } = ports;

  function openChannelTicket(event: ChannelRequest, actor: string, refs: ChannelRef[], confirmedBy?: string, topic?: string,
    parent?: string, material: string[] = [], target?: string) {
    const channelActor = event.sender;
    // Channel messages stay at their original addresses. An Engine thread is owned only by this case.
    const trigger = { ...event.trigger, human: true, addressed: 'direct' as const,
      threads: [{ source: 'workbench-case', id: event.trigger.id }],
      meta: confirmedBy && !event.trigger.channel ? { channelActor, confirmedBy }
        : { ...event.trigger.meta, channelActor, confirmedBy } };
    const { ticket } = start(actor, {
      project: event.project, agent: event.agent, request: event.request, title: event.request.slice(0, 100),
      nonce: trigger.id, material, priority: 'normal', topic: topic ?? event.topic, parent, target,
    }, trigger, true);
    if (!ticket) throw new WorkbenchError('委托未获准。', 409);
    for (const ref of refs) linkOrigin(ref, ticket);
    return ticket;
  }

  function receiveChannel(event: ChannelRequest, reference?: ChannelRef | string | null) {
    return store.atomic(() => {
      if (event.sender.provider !== 'github' || event.trigger.source !== 'github') return { status: 'denied' as const };
      if (links.seen(event.trigger.id)) return { status: 'duplicate' as const };
      const actor = links.member(event.sender, event.trigger.at);
      const project = projectById.get(event.project);
      if (!actor || !project || !member(project, actor)) return { status: 'unbound' as const };
      if (!event.trigger.human || !mayStart(project, actor)) return { status: 'denied' as const };
      const record = (outcome: { ticket: string } | { reason: string }) => {
        links.record({ ...event, reference: reference ?? undefined }, actor, outcome);
        if (event.revision) links.revise(event.trigger.id, event.revision, event.trigger.text, false);
      };
      const pending = (reason: string) => {
        record({ reason });
        askHuman(project, { kind: 'channel', subject: event.trigger.id, title: '有一条 GitHub 请求需要确认归属', detail: reason });
        return { status: 'pending' as const };
      };
      const observed = ports.sourceEvents.observed(project.id, event.sender.provider, event.trigger.id, event.revision);
      if (observed) return { status: observed };
      if (ports.sourceEvents.mode(project).observe.includes(event.sender.provider)) {
        const refs = [event.origin, ...(event.parentMessage ? [event.parentMessage] : []),
          ...(reference && typeof reference !== 'string' ? [reference] : [])];
        const proposal = routingMatch(project, actor, refs, typeof reference === 'string' ? reference : undefined);
        const conflict = !!proposal.reason || reference === null ||
          (proposal.ticket ? !!(event.topic && workOf(proposal.ticket)?.topic && workOf(proposal.ticket)?.topic !== event.topic)
            : typeof reference !== 'object' || !!(reference?.project && reference.project !== project.id)
              || !selectAgent(project, event.topic, event.agent));
        ports.sourceEvents.observing(project, event.sender.provider, event.trigger.id, event.trigger.at, event.topic, event.revision, conflict);
        return { status: conflict ? 'would_review' as const : 'would_attach' as const };
      }
      if (reference === null) return pending('引用无法核对，需由项目维护人确认。');
      const refs = [event.origin, ...(event.parentMessage ? [event.parentMessage] : []), ...(reference && typeof reference !== 'string' ? [reference] : [])];
      const matched = routingMatch(project, actor, refs, typeof reference === 'string' ? reference : undefined);
      if (matched.reason) return pending(matched.reason);
      const existing = matched.ticket;
      const message = messageRef(event.trigger.id, event.trigger.url ?? event.origin.url);
      if (existing) {
        const target = workOf(existing)!;
        if (target.project === project.id && event.topic && target.topic && event.topic !== target.topic)
          return pending('来源话题和工单所在主题不同，请核对这条消息的归属。');
        linkOrigin(target.project === project.id ? message : messageRef(event.trigger.id), existing);
        if (target.project === project.id) {
          for (const ref of refs) if (!ref.project || ref.project === project.id) linkOrigin(ref, existing);
        }
        record({ ticket: existing });
        // Cross-project links carry a reference only. A target project's members never inherit the source conversation.
        audit(existing, 'channel.input-linked', { actor, event: event.trigger.id, channelActor: event.sender,
          project: target.project, topic: target.topic, crossed: target.project !== project.id });
        return { status: 'linked' as const, ticket: existing };
      }
      if (typeof reference !== 'object' || reference.project && reference.project !== project.id)
        return pending('需要确认工单归属。已有项目或主题的讨论也可继续归档。');
      if (!selectAgent(project, event.topic, event.agent))
        return pending('该主题没有唯一且在岗的执行 Agent，请确认由谁牵头。');
      const ticket = openChannelTicket(event, actor, [...refs, message]);
      record({ ticket });
      return { status: 'created' as const, ticket };
    });
  }

  function mayReviewChannel(project: Project, actor: string, pending: PendingRequest) {
    return pending.request.sender.provider === 'github' && maintain(project, actor);
  }

  function resolveChannel(actor: string, id: string, decision: IntakeDecision) {
    return store.atomic(() => {
      const pending = requireValue(links.getPending(id), '这条消息已处理，请刷新。', 409);
      const event = pending.request;
      const project = projectFor(event.project, actor);
      if (!mayReviewChannel(project, actor, pending)) throw new WorkbenchError('当前没有处理该命令的权限。', 403);
      if (decision.action === 'dismiss') {
        links.settle(id);
        closeDecision('channel', id);
        audit(project.id, 'channel.dismissed', { actor, event: id });
        return {};
      }
      if (links.member(event.sender, event.trigger.at) !== pending.member || !mayStart(project, pending.member))
        throw new WorkbenchError('原发言人的账号绑定或项目权限已变化，请重新提交。', 409);
      if (decision.action === 'project' || decision.action === 'topic') {
        const topic = decision.action === 'topic' ? decision.topic : undefined;
        if (topic && !topicsFor(project).some(item => item.id === topic)) throw new WorkbenchError('请选择当前项目的主题。');
        links.archive(id, topic);
        closeDecision('channel', id);
        audit(project.id, 'channel.archived', { actor, member: pending.member, event: id, topic });
        return {};
      }
      const explicit = typeof event.reference === 'object' ? event.reference : undefined;
      const originalRefs = [event.origin, ...(event.parentMessage ? [event.parentMessage] : []), ...(explicit ? [explicit] : [])];
      const matched = routingMatch(project, pending.member, originalRefs, typeof event.reference === 'string' ? event.reference : undefined);
      const ticket = decision.action === 'link' ? decision.ticket
        : !decision.separate && (!decision.project || decision.project === project.id) ? matched.ticket : undefined;
      if (ticket && decision.action === 'create' && decision.target)
        throw new WorkbenchError('已匹配原工单，请续原单或明确另开代码工单。', 409);
      if (ticket && (!mayLinkWork(project, actor, ticket) || !mayLinkWork(project, pending.member, ticket)))
        throw new WorkbenchError('请选择双方有权限且已关联的项目工单。', 409);
      const decisionTopic = decision.action === 'create' ? decision.topic : undefined;
      const sourceTicket = links.ticket(event.origin);
      const ref = messageRef(id, event.trigger.url ?? event.origin.url);
      const citedTicket = typeof event.reference === 'string' ? event.reference : explicit && links.ticket(explicit);
      const destination = decision.action === 'create' && decision.project ? projectFor(decision.project, actor) : project;
      if (!relatedProjects(project, destination) || !mayStart(destination, pending.member) || !maintain(destination, actor))
        throw new WorkbenchError('双方须有目标项目的权限，且确认人须维护目标项目。', 403);
      const crossed = destination.id !== project.id;
      if (crossed && (decision.action !== 'create' || !decision.brief || sensitiveText.test(decision.brief)))
        throw new WorkbenchError('请为目标项目填写可共享的任务说明。', 409);
      const chosen = decision.action === 'create' ? { ...event, project: destination.id, agent: decision.agent ?? (crossed ? 'auto' : event.agent),
        request: crossed ? decision.brief! : event.request,
        ...(crossed ? { topic: undefined, trigger: { ...event.trigger, channel: undefined, url: undefined } } : {}) } : event;
      const target = ticket ?? openChannelTicket(chosen, pending.member, [crossed ? messageRef(id) : ref], actor,
        decisionTopic, decision.action === 'create' ? decision.parent : undefined, decision.action === 'create' ? decision.material : undefined,
        decision.action === 'create' ? decision.target : undefined);
      const sameProject = workOf(target)?.project === project.id;
      linkOrigin(sameProject ? ref : messageRef(id), target);
      const parentTicket = event.parentMessage && links.ticket(event.parentMessage);
      if (sameProject && [sourceTicket, citedTicket, parentTicket].every(candidate => !candidate || candidate === target)) {
        linkOrigin(event.origin, target);
        if (explicit && (!explicit.project || explicit.project === project.id)) linkOrigin(explicit, target);
      }
      links.settle(id, target);
      closeDecision('channel', id);
      audit(target, 'channel.confirmed', { actor, member: pending.member, event: id, sourceProject: project.id });
      return { ticket: target };
    });
  }

  return { receiveChannel, mayReviewChannel, resolveChannel };
}
