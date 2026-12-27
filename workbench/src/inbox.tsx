import { Input, TextArea } from './components/input.tsx';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, Bell, Bot, CheckCheck, ChevronRight, ClipboardCheck, GitPullRequest, Inbox, Link2, ListChecks, LockKeyhole, MessageSquare, ShieldCheck, Workflow } from 'lucide-react';
import { api, useData, useTickets, type DispatchReadiness, type Decision, type Knowledge, type Ticket } from './api.ts';
import { TicketPicker } from './components/ticket-picker.tsx';
import { ExecutionEnvironment, ExecutionTargetPicker, executionTargetState, useExecutionTargets } from './execution-target.tsx';
import { AgentOptions, MaterialPicker } from './creation.tsx';
import { decisionRoute, go, personalChatRoute, projectWorkRoute, routeFor, workFromInbox, type PageProps } from './navigation.ts';
import { AnswerControls, GrantButton, GrantScope, AcceptDevelopment } from './decision-controls.tsx';
import { Button } from './components/button.tsx';
import { Markdown } from './markdown.tsx';
import { date, Empty, Ext, Failure, Field, Loading, Modal, Section, Segments, TicketStatus, TopicOptions, useActions, useSessionScroll, useStored, Version } from './ui.tsx';

export const decisionVisual = {
  membership: [ShieldCheck, '成员申请'], channel: [Link2, '确认归属'], intake: [Workflow, '确认分工'],
  answer: [Bot, 'Agent 提问'], access: [LockKeyhole, '资料授权'], acceptance: [ClipboardCheck, '交付验收'],
  development: [GitPullRequest, '研发委托'], 'development-returned': [GitPullRequest, '研发退回'],
  delivery: [GitPullRequest, '交付证据'], blocked: [Workflow, '执行阻塞'], budget: [Workflow, '费用核对'],
  feedback: [Workflow, '反馈改进'],
  'engineering-request': [GitPullRequest, '研发请求'], 'engineering-return': [CheckCheck, '研发回执'],
  approval: [ShieldCheck, '项目审批'],
} as const;
export const decisionTone = {
  membership: 'amber', channel: 'blue', intake: 'blue', answer: 'blue', development: 'blue',
  acceptance: 'green', delivery: 'green', access: 'amber', approval: 'amber',
  'engineering-request': 'amber', 'engineering-return': 'blue', blocked: 'red', budget: 'red', feedback: 'red', 'development-returned': 'red',
} as const;
const inboxScopes = [['all', '全部项目'], ['project', '当前项目']] as const;

function decisionHeadline(item: Decision, following?: boolean) {
  return following ? item.title : item.ticketTitle ?? item.title;
}

export function DecisionSummary({ item, project, added, following }: {
  item: Decision; project?: string; added?: boolean; following?: boolean;
}) {
  const [Icon, category] = decisionVisual[item.kind];
  const headline = decisionHeadline(item, following);
  const action = item.kind === 'engineering-request' && !item.title.includes('接手') ? '答复研发'
    : item.kind === 'answer' ? '回复 Agent' : category;
  const explanation = item.question?.text || item.request?.text || item.detail
    || (item.kind !== 'acceptance' && item.title !== headline ? item.title : undefined);
  return <>
    <span className="inbox-icon"><Icon size={18} /></span>
    <div className="inbox-item-body">
      <div className="inbox-item-meta">{added && <span className="new-action">新增</span>}
        <span className="category-label">{action}</span>
        {project && !following && <span>{project}</span>}
        {item.version && <Version version={item.version} />}
      </div>
      <strong title={item.ticket ? headline + ' · ' + item.ticket : headline}>{headline}</strong>
      {explanation && explanation !== headline && <p>{explanation}</p>}
    </div>
    <div className="inbox-item-end"><time>{date(item.openedAt)}</time><ChevronRight size={17} /></div>
  </>;
}

// Only remember decision identifiers for this account and session. Do not count
// passive progress, or promote a pending prerequisite to a new notification.
function useNewDecisions(items: Decision[], scope: string, delayed: boolean) {
  const [seen, remember] = useStored<string | undefined>('seen-inbox:' + scope, undefined);
  const snapshot = JSON.stringify(items.map(item => item.id).sort());
  const [visit, setVisit] = useState({ scope, seen });
  const baseline = visit.scope === scope ? visit.seen : seen;
  useEffect(() => {
    if (visit.scope !== scope) setVisit({ scope, seen });
    const visibility = () => {
      if (document.visibilityState === 'hidden') setVisit({ scope, seen });
    };
    document.addEventListener('visibilitychange', visibility);
    let timer: number | undefined;
    if (!delayed && seen !== snapshot && document.visibilityState === 'visible') {
      timer = window.setTimeout(() => {
        if (document.visibilityState !== 'visible') return;
        if (baseline === undefined) setVisit({ scope, seen: snapshot });
        remember(snapshot);
      }, 700);
    }
    return () => { document.removeEventListener('visibilitychange', visibility); window.clearTimeout(timer); };
  }, [scope, snapshot, seen, delayed, visit.scope, baseline]);
  // Session state may be missing or belong to an older version.
  if (baseline === undefined) return new Set<string>();
  try {
    const prior: unknown = JSON.parse(baseline);
    if (Array.isArray(prior)) {
      const previous = new Set(prior);
      return new Set(items.filter(row => !previous.has(row.id)).map(row => row.id));
    }
  } catch { /* Empty baseline */ }
  return new Set<string>();
}

function DependencyNote({ item, origin, grouped }: { item: Decision; origin: string; grouped?: boolean }) {
  const title = grouped ? item.title : item.ticketTitle ?? item.title;
  if (!item.ticket) return <p className="dependency-note">{title} · {item.detail}</p>;
  return <a className="dependency-note" href={workFromInbox(routeFor(item.project, 'work', item.ticket, 'activity'), origin)}>
    <Workflow size={15} aria-hidden="true" /><span>{title} · {item.detail}</span>
    <span className="sr-only">查看主单与前置进度</span><ChevronRight size={14} aria-hidden="true" />
  </a>;
}

// Open only the exact question, grant request or development offer selected in the inbox.
// No details are prefetched for other rows, and acceptance always opens the full version.
function InlineDecision({ item, href, following, onExisting }: {
  item: Decision; href: string; following: boolean; onExisting: (url: string) => void;
}) {
  const detail = useData<Ticket>(item.ticket ? 'ticket/' + item.ticket : '', 3500);
  const ticket = detail.data;
  if (detail.error) return <Failure error={detail.error} retry={() => void detail.refetch()} />;
  if (!ticket) return <Loading />;
  const same = ticket.id === item.ticket && ticket.work.project === item.project && (ticket.work.version ?? 1) === item.version;
  const question = same && item.kind === 'answer' && ticket.questions.find(q => q.id === item.card);
  const access = same && item.kind === 'access' && ticket.requests.find(r => r.id === item.subject && r.canGrant);
  const development = same && item.kind === 'development' && ticket.work.development && !ticket.endReason && !ticket.work.accepted
    ? ticket.work.development : undefined;
  const reason = item.detail?.startsWith('仅本工单、') ? item.detail.split('\n').slice(1).join('\n') : item.detail;
  return <>
    {question ? <><p className="quick-context">{question.text}</p>
      <AnswerControls ticket={ticket.id} question={question} onExisting={id => onExisting(href + '&reply=' + encodeURIComponent(id))} />
    </> : access ? <div className="grant"><GrantScope request={access} /><GrantButton ticket={ticket.id} request={access} /></div>
      : development ? <>
        {ticket.request?.trim() !== decisionHeadline(item, following).trim() && <p className="quick-context">{ticket.request}</p>}
        <p className="quick-scope">{development.repository} · {development.base} · 仅限 {development.paths.join('、')}</p>
        {reason && <p className="quick-context">{reason}</p>}
        <AcceptDevelopment ticket={ticket.id} offer={item.id} />
      </> : <p role="status">这项请求已处理或已变化，请核对工单。</p>}
    <a className="text-button" href={href}>{development ? '查看工单或退回' : '查看完整工单'}<ArrowRight size={14} /></a>
  </>;
}

export function InboxPage(props: PageProps) {
  const { project, workspace } = props;
  const [savedScope, rememberScope] = useStored<'all' | 'project'>('inbox-scope:' + project.id, 'all');
  const scope = props.route.inboxScope ?? savedScope;
  useEffect(() => {
    if (savedScope !== scope) rememberScope(scope);
  }, [scope, savedScope, project.id]);
  function setScope(next: 'all' | 'project') {
    if (next === scope) return;
    rememberScope(next);
    window.location.replace(routeFor(project.id, 'inbox') + '?scope=' + next);
  }
  const [openedId, open] = useState<string | undefined>(props.route.decision);
  useEffect(() => { open(props.route.decision); }, [props.route.decision]);
  function closeModal() {
    open(undefined);
    if (props.route.decision) window.location.replace(routeFor(project.id, 'inbox'));
  }
  const opened = workspace.needsYou.find(row => row.actionable && row.id === openedId);
  const scoped = workspace.needsYou.filter(d => scope === 'all' || d.project === project.id);
  const fresh = scoped.filter(d => d.actionable);
  const deferred = scoped.filter(d => !d.actionable);
  const [showStatus, setStatus] = useState(false);
  const [inline, expand] = useState<string>();
  const [priorReply, showReply] = useState<string>();
  useEffect(() => { expand(undefined); showReply(undefined); }, [scope, project.id, workspace.actor]);
  useEffect(() => {
    if (inline && !fresh.some(item => item.id === inline)) expand(undefined);
  }, [inline, fresh]);
  const additions = useNewDecisions(fresh, scope === 'all' ? '*' : project.id, !!props.inboxSync?.delayed);
  const syncTime = props.inboxSync?.at && new Date(props.inboxSync.at);
  const scroll = useSessionScroll('inbox:' + scope + ':' + project.id);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [scrolling, setScrolling] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const order = useRef<string[]>([]);
  const previousRows = useRef<string[]>([]);
  const held = hover || focus || scrolling;
  const groups = new Map<string, Decision[]>();
  for (const decision of fresh) {
    const key = decision.ticket ?? decision.id;
    const group = groups.get(key);
    if (group) group.push(decision);
    else groups.set(key, [decision]);
  }
  const keys = held ? [...new Set([...order.current, ...groups.keys()])].filter(key => groups.has(key)) : [...groups.keys()];
  if (held) {
    const ranks = new Map(previousRows.current.map((id, index) => [id, index]));
    for (const items of groups.values()) items.sort((a, b) =>
      (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity));
  }
  const decisions = keys.flatMap(key => groups.get(key)!);
  useLayoutEffect(() => { order.current = keys; previousRows.current = decisions.map(row => row.id); });
  const latest = useTickets({ project: project.id, purpose: 'work', limit: 6 }, true, 4000).rows;
  const memberAgents = workspace.agents.filter(a => a.projects.includes(project.id));
  return <div className="page-scroll" ref={scroll.ref} onScroll={event => {
    scroll.onScroll(event);
    setScrolling(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setScrolling(false), 500);
  }}><div className="dashboard">
    <div className="dashboard-heading">
      <div><h1>待我处理 {!!decisions.length && <span className="heading-count">{decisions.length}</span>}</h1>
        <button className="inbox-sync" type="button" aria-haspopup="dialog" onClick={() => setStatus(true)}>
          <Bell size={14} aria-hidden />
          {props.inboxSync?.delayed ? '暂未同步' : additions.size ? '新增 ' + additions.size + ' 项' : '站内提醒'}
          {syncTime ? <time dateTime={syncTime.toISOString()}>{syncTime.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} 同步</time> : null}
        </button></div>
      <Segments value={scope} onChange={setScope} items={inboxScopes} label="待办范围" />
    </div>
    {showStatus && <Modal title="站内提醒" close={() => setStatus(false)}>
      <div className="form">
        <p>{props.inboxSync?.delayed ? '工作台暂时无法刷新。请联网后再核对待办。' : '打开工作台时自动更新，切回页面会再次核对。'}</p>
        <p>只统计现在能处理的事项。前置任务通过后，下一步才加入待办。普通进度留在原工单。</p>
        <p className="muted-text">关闭页面后不会发送系统通知或后台推送。</p>
      </div>
    </Modal>}
    <div className="dashboard-grid">
      <div className="dashboard-main">
        {priorReply && <div className="quick-result" role="status">
          <a href={priorReply}>另一端已处理，查看原答复 <ArrowRight size={14} /></a>
          <button className="text-button" onClick={() => showReply(undefined)}>收起</button>
        </div>}
        <section className="inbox-list" aria-label="待办" onPointerEnter={e => setHover(e.pointerType === 'mouse')}
          onPointerLeave={() => setHover(false)} onFocus={() => setFocus(true)}
          onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocus(false); }}>
          {decisions.length ? keys.map(key => <div key={key} className="inbox-group">{groups.get(key)!.map((d, index) => {
            const href = decisionRoute(d, project.id);
            const contents = <DecisionSummary item={d} added={additions.has(d.id)} following={index > 0}
              project={scope === 'all' ? workspace.projects.find(p => p.id === d.project)?.title : undefined} />;
            if (href && d.ticket && (d.kind === 'answer' || d.kind === 'access' || d.kind === 'development')) {
              const expanded = inline === d.id;
              return <div key={d.id} className="inbox-quick" onKeyDown={event => {
                if (event.key !== 'Escape' || event.nativeEvent.isComposing || !expanded) return;
                expand(undefined);
                event.currentTarget.querySelector<HTMLButtonElement>('.inbox-row')?.focus({ preventScroll: true });
              }}>
                <button type="button" className="inbox-row" aria-expanded={expanded} aria-controls={expanded ? 'quick-' + d.id : undefined}
                  data-tone={decisionTone[d.kind]} onClick={() => expand(expanded ? undefined : d.id)}>{contents}</button>
                {expanded && <div className="inbox-quick-body" id={'quick-' + d.id}>
                  <InlineDecision item={d} href={href} following={index > 0} onExisting={showReply} />
                </div>}
              </div>;
            }
            return href ? <a key={d.id} className="inbox-row" data-tone={decisionTone[d.kind] ?? 'blue'} href={href}>{contents}</a>
              : <button key={d.id} className="inbox-row" data-tone={decisionTone[d.kind] ?? 'blue'} type="button" onClick={() => open(d.id)}>{contents}</button>;
          })}{deferred.filter(d => d.ticket === key).map(d =>
            <DependencyNote key={d.id} item={d} origin={project.id} grouped />)}</div>) : !deferred.length && <Empty title="待办已清空" description="需要你授权、答复或验收的事项会显示在这里。" icon={<CheckCheck />} />}
        </section>
        {deferred.some(d => !d.ticket || !groups.has(d.ticket)) && <details className="form-disclosure inbox-deferred">
          <summary>等待前置验收 · 暂不计入待办</summary>
          {deferred.filter(d => !d.ticket || !groups.has(d.ticket)).map(d =>
            <DependencyNote key={d.id} item={d} origin={project.id} />)}
        </details>}
        <Section title="最近协作" action={<a href={projectWorkRoute(project.id)} className="text-button">全部工单 <ArrowRight size={15} /></a>}>
          {latest.length ? latest.map(item => <a className="recent-row" href={workFromInbox(routeFor(project.id, 'work', item.id), project.id)} key={item.id}>
            <ListChecks size={17} /><div><strong>{item.title}</strong><small>{workspace.agents.find(a => a.id === item.work.agent)?.title ?? item.work.agent} · {date(item.updatedAt)}</small></div>
            <TicketStatus ticket={item} /><ChevronRight className="recent-arrow" size={16} />
          </a>) : <p className="muted-text">这个项目还没有工单。</p>}
        </Section>
      </div>
      <aside className="dashboard-side">
        <Section title="当前项目"><a className="project-shortcut" href={routeFor(project.id, 'project')}><span className="project-shortcut-icon"><Workflow size={20} /></span>
          <strong>{project.title}</strong><ArrowRight size={16} /></a>
          <dl className="project-counts"><div><dt>在岗 Agent</dt><dd>{memberAgents.filter(a => a.activeProjects.includes(project.id)).length}</dd></div>
            <div><dt>已接入来源</dt><dd>{project.resources.filter(r => r.state === 'bound').length}</dd></div></dl>
          <a className="inspector-link" href={routeFor(project.id, 'knowledge')}><LockKeyhole size={16} /><span>项目知识</span><ChevronRight size={15} /></a>
          <a className="inspector-link" href={personalChatRoute(undefined, project.id)}><Bot size={16} /><span>与我的 Agent 对话</span><ChevronRight size={15} /></a>
        </Section>
      </aside>
    </div>
  </div>
  {opened && <DecisionModal key={opened.id} {...props} decision={opened} close={closeModal} />}
  </div>;
}

function JoinDecision({ project, decision, close }: { project: string; decision: Decision; close: () => void }) {
  const { run, busy } = useActions();
  async function decide(approve: boolean) {
    const result = await run(() => api('membership/' + decision.subject, { approve }), approve ? '已加入项目' : '已拒绝申请');
    if (result) close();
  }
  return <Modal title={decision.title} close={close}>
    <div className="detail-stack"><strong>{project}</strong><p>{decision.detail}</p>
      <p className="form-note">加入仅对当前项目生效。受限资料和设备仍需单独授权。</p>
      <div className="form-actions"><Button type="button" variant="outline" disabled={busy} onClick={() => void decide(false)}>拒绝</Button>
        <Button type="button" disabled={busy} onClick={() => void decide(true)}>同意加入</Button></div>
    </div>
  </Modal>;
}

function DecisionModal({ workspace, decision, close }: PageProps & { decision: Decision; close: () => void }) {
  if (decision.kind === 'membership') return <JoinDecision decision={decision} close={close}
    project={workspace.projects.find(item => item.id === decision.project)?.title ?? ''} />;
  if (decision.kind === 'feedback') return <FeedbackDecision workspace={workspace} decision={decision} close={close} />;
  const project = workspace.projects.find(p => p.id === decision.project)!;
  const channel = decision.kind === 'channel';
  const sourceTicket = decision.request && 'sourceTicket' in decision.request && typeof decision.request.sourceTicket === 'string'
    ? decision.request.sourceTicket : '';
  const [draft, set] = useStored('decision:' + decision.id, { action: sourceTicket ? 'link' : 'create',
    ticket: sourceTicket, agent: '', device: '', topic: decision.request?.topic ?? '', material: [] as string[],
    project: project.id, brief: '', separate: false, repository: '' });
  const scope = [project, ...workspace.projects.filter(p => p.id !== project.id
    && (p.parent === project.id || p.id === project.parent || project.relatedProjects.includes(p.id))
    && p.members.some(m => m.name === decision.request?.sender))];
  const destinations = scope.filter(p => p.maintain);
  const target = channel && draft.action === 'create' ? destinations.find(p => p.id === draft.project) ?? project : project;
  const crossed = target.id !== project.id;
  const repositories = target.deliveryTargets.filter(ref => ref.eligibleAgents.length);
  const repository = repositories.find(ref => ref.ref === draft.repository);
  const [linkedProject, setLinkedProject] = useState<string>();
  const [hint, setHint] = useState<{ agent: string | null; summary: string }>();
  const duty = decision.request && 'function' in decision.request ? decision.request.function : undefined;
  const agents = workspace.agents.filter(a => a.activeProjects.includes(target.id) && (!duty || a.function === duty)
    && (!decision.eligibleAgents || decision.eligibleAgents.includes(a.id))
    && (!repository || repository.eligibleAgents.includes(a.id)));
  const selectedAgent = agents.some(agent => agent.id === draft.agent) ? draft.agent
    : !channel && agents.length === 1 ? agents[0]!.id : '';
  const noAgent = !agents.length && (!channel || !!repository);
  const candidate = !channel && !decision.waiting.length && draft.action === 'create'
    ? agents.find(agent => agent.id === selectedAgent) : undefined;
  const targets = useExecutionTargets(candidate ? target.id : undefined);
  const picked = candidate && draft.agent === candidate.id ? draft.device || '' : '';
  const devices = candidate && executionTargetState(targets, candidate, picked);
  const missingDevice = candidate && devices && (picked ? !devices.selected
    : devices.needsChoice || (candidate.executionCapabilities.remote && !devices.ready));
  const blocked = draft.action === 'create' && (!!decision.waiting.length || noAgent || !channel && !selectedAgent || missingDevice);
  const materials = useData<Knowledge[]>(channel && draft.action === 'create' ? 'knowledge/' + target.id : '');
  const { run, busy } = useActions();
  return <Modal title={decision.title} close={close}><form className="form" onSubmit={async e => {
    e.preventDefault();
    if (blocked) return;
    const data = draft.action === 'link' ? { action: 'link', ticket: draft.ticket }
      : draft.action === 'create' ? { action: 'create', agent: selectedAgent || undefined, ...(picked && { device: picked }),
        ...(channel ? { topic: draft.topic || undefined, material: draft.material, separate: draft.separate,
          target: draft.repository || undefined,
          ...(crossed ? { project: target.id, brief: draft.brief.trim() } : {}) } : {}) }
      : draft.action === 'topic' ? { action: 'topic', topic: draft.topic } : { action: draft.action };
    const result = await run(() => api<{ ticket?: string }>((channel ? 'channels/' : 'intake/') + decision.subject + '/resolve', data), '已处理待办');
    if (result) {
      close();
      if (result.ticket) go((draft.action === 'link' ? linkedProject : target.id) ?? project.id, 'work', result.ticket);
    }
  }}>
    <div className="context-preview"><div className="inline-meta">{decision.request?.sender && <strong>{decision.request.sender}</strong>}
      {decision.request && 'url' in decision.request && typeof decision.request.url === 'string' && <Ext href={decision.request.url}>原消息</Ext>}</div>
      {decision.request?.text && <Markdown text={decision.request.text} />}
      {decision.detail && <p className="muted-text">{decision.detail}</p>}
    </div>
    {!!decision.waiting.length && decision.ticket && <Button variant="outline" type="button"
      onClick={() => { close(); go(project.id, 'work', decision.ticket); }}>查看主单与前置进度</Button>}
    {!decision.waiting.length && !channel && decision.kind === 'intake' && decision.request && project.maintain && workspace.assistantEnabled
      && <div className="detail-stack">
        <div className="actions"><Button type="button" variant="outline" size="sm" disabled={busy} onClick={async () => {
          const result = await run(() => api<{ value: NonNullable<typeof hint> }>('intake/' + decision.subject + '/draft', {}));
          if (result) setHint(result.value);
        }}>生成接单建议</Button></div>
        {hint && <div className="context-preview"><p>{hint.summary}</p>
          {agents.some(agent => agent.id === hint.agent) && <Button type="button" variant="ghost" size="sm"
            onClick={() => set({ ...draft, action: 'create', agent: hint.agent!, device: '' })}>选择建议的 Agent</Button>}
        </div>}
      </div>}
    <Field label="处理方式"><select value={draft.action} onChange={e => set({ ...draft, action: e.target.value })}>
      <option value="create">{channel ? '新建工单' : '确认执行 Agent'}</option>
      {channel && <><option value="link">关联已有工单</option><option value="project">记到项目</option>
        {!!project.topics.length && <option value="topic">记到主题</option>}</>}
      <option value="dismiss">忽略</option>
    </select></Field>
    {draft.action === 'link' && <Field label="关联工单"><TicketPicker projects={scope.filter(p => p.mayStart)} value={draft.ticket}
      onChange={(ticket, target) => { setLinkedProject(target); set({ ...draft, ticket }); }} /></Field>}
    {channel && draft.action === 'create' && destinations.length > 1 && <Field label="工单项目"><select value={target.id}
      onChange={e => set({ ...draft, project: e.target.value, topic: '', agent: '', material: [], repository: '' })}>
      {destinations.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
    </select></Field>}
    {crossed && <Field label="可共享的委托说明" hint="目标项目按这份说明建立工单。"><TextArea rows={3} required maxLength={3500}
      value={draft.brief} onChange={e => set({ ...draft, brief: e.target.value })} /></Field>}
    {channel && draft.action === 'create' && (repositories.length > 0 || draft.repository) && <Field label="交付仓库"><select value={draft.repository ?? ''}
      onChange={e => {
        const selected = repositories.find(ref => ref.ref === e.target.value);
        set({ ...draft, repository: e.target.value, agent: !selected || selected.eligibleAgents.includes(draft.agent) ? draft.agent : '' });
      }}>
      <option value="">只读协作</option>
      {draft.repository && !repository && <option value={draft.repository} disabled>原交付仓库已不可用</option>}
      {repositories.map(ref => <option key={ref.ref} value={ref.ref}>{ref.label} · {ref.externalId}</option>)}
    </select></Field>}
    {!decision.waiting.length && draft.action === 'create' && noAgent && <div role="status" className="context-preview">
      <strong>还没有能接这项工作的 Agent</strong>
      <p>请项目维护人核对职责、执行权限和设备。这项请求会保留，尚未派工或扣费。</p>
      {target.maintain && (workspace.agents.some(agent => agent.activeProjects.includes(target.id))
        ? <a className="text-button" href={routeFor(target.id, 'project', undefined, 'routing')}>检查项目分工 <ArrowRight size={14} /></a>
        : <a className="text-button" href={routeFor(target.id, 'project', undefined, 'structure')}>接入项目 Agent <ArrowRight size={14} /></a>)}
    </div>}
    {!decision.waiting.length && draft.action === 'create' && !noAgent && <Field label="执行 Agent"><select required={!channel || !!repository} value={selectedAgent}
      onChange={e => set({ ...draft, agent: e.target.value, device: '' })}><AgentOptions agents={agents}
        allLabel={repository ? '选择有交付资格的 Agent' : channel ? '沿用请求或项目配置' : '选择 Agent'} /></select></Field>}
    {candidate && devices && (devices.needsChoice || picked || candidate.executionCapabilities.remote || devices.choices.length > 0) &&
      <div className="detail-stack">
        {devices.needsChoice || picked
          ? <ExecutionTargetPicker project={target.id} agent={candidate} targets={targets} value={picked}
            onChange={device => set({ ...draft, agent: selectedAgent, device })} hideManagement />
          : <ExecutionEnvironment project={target.id} agent={candidate} targets={targets} value=""
            onChange={device => set({ ...draft, agent: selectedAgent, device })} hideManagement />}
        {devices.needsChoice && !devices.choices.length && <p role="status" className="form-note">
          请 {candidate.owner === workspace.actor ? <a href="#/account?tab=workers" onClick={close}>在我的 Worker 中</a> : candidate.owner}
          登记设备并授权本项目。此请求会保留。</p>}
        {(devices.selected ?? devices.implied) && !(devices.selected ?? devices.implied)!.readyAgents.includes(candidate.id)
          && <p role="status" className="form-note">确认后等待这台设备就绪，其他设备不会重复接单。</p>}
      </div>}
    {channel && ['topic', 'create'].includes(draft.action) && <Field label="主题"><select value={draft.topic} required={draft.action === 'topic'}
      onChange={e => set({ ...draft, topic: e.target.value })}><TopicOptions project={target} empty={crossed ? '未归入主题' : '按来源默认'} /></select></Field>}
    {channel && draft.action === 'create' && <details className="form-disclosure"><summary>资料与单独开单</summary>
      <MaterialPicker entries={materials.data ?? []} values={draft.material} onChange={material => set({ ...draft, material })} />
      {!crossed && <label className="check-row">
        <input type="checkbox" checked={draft.separate} onChange={e => set({ ...draft, separate: e.target.checked })} />
        <span>这条消息需要单独开单</span>
      </label>}
    </details>}
    <div className="form-actions"><Button type="submit" disabled={busy || blocked}>{draft.action === 'create' && !channel ? '确认分派' : '确认'}</Button></div>
  </form></Modal>;
}

function FeedbackDecision({ workspace, decision, close }: { workspace: PageProps['workspace']; decision: Decision; close: () => void }) {
  const project = workspace.projects.find(p => p.id === decision.project)!;
  const agents = workspace.agents.filter(a => a.activeProjects.includes(project.id));
  const [action, setAction] = useState<'ticket' | 'dismiss' | ''>('');
  const [title, setTitle] = useState('反馈改进');
  const [request, setRequest] = useState('');
  const [agent, setAgent] = useState('');
  const readiness = useData<DispatchReadiness>(action === 'ticket' ? 'project/' + project.id + '/dispatch-readiness?agent=' + encodeURIComponent(agent || 'auto') : '');
  const { run, busy } = useActions();
  const invalid = !action || (action === 'ticket' && (!request.trim() || !readiness.data || !!readiness.error || readiness.data.state === 'blocked'));
  return <Modal title={decision.title} close={close}><form className="form" onSubmit={async event => {
    event.preventDefault();
    if (invalid) return;
    const outcome = await run(() => api<{ ticket?: string }>('feedback/' + decision.subject + '/resolve',
      action === 'dismiss' ? { action: 'dismiss' } : { action: 'ticket', title, request: request.trim() || undefined, agent: agent || undefined }),
      '反馈已处理');
    if (outcome) {
      close();
      if (outcome.ticket) go(project.id, 'work', outcome.ticket);
    }
  }}>
    <div className="context-preview"><Markdown text={decision.detail ?? ''} /></div>
    {decision.reports?.map(row => <a key={row.ticket} href={routeFor(project.id, 'work', row.ticket, 'delivery')} className="text-button">
      {row.title} · 第 {row.version} 版 · {row.total} 条建议 <ArrowRight size={14} />
    </a>)}
    <Field label="处理方式"><select value={action} onChange={event => setAction(event.target.value as 'ticket' | 'dismiss')}>
      <option value="" disabled>选择处理方式</option>
      <option value="ticket">转为改进工单</option><option value="dismiss">忽略本次反馈</option>
    </select></Field>
    {action === 'ticket' && <>
      <Field label="工单标题"><Input value={title} maxLength={100} onChange={event => setTitle(event.target.value)} /></Field>
      <Field label="改进要求" hint="只填写可以与项目共享的要求，反馈原文不会直接发给 Agent。"><TextArea required rows={4} maxLength={3500} value={request}
        onChange={event => setRequest(event.target.value)} /></Field>
      <Field label="执行 Agent"><select value={agent} onChange={event => setAgent(event.target.value)}>
        <option value="">按项目职责分派</option>
        {agents.map(row => <option key={row.id} value={row.id}>{row.title} · {row.owner}</option>)}
      </select></Field>
      {readiness.error ? <p role="alert">暂时无法核对派工条件，请重新选择执行成员。</p>
        : !readiness.data ? <p role="status">正在核对派工条件…</p> : <div className="muted-text">
          {'agent' in readiness.data && <p>{readiness.data.agent?.name} {readiness.data.estimate !== undefined && ' · 预计预留 ' + readiness.data.estimate + ' 积分'}</p>}
          {readiness.data.issues.map(issue => <p key={issue.reason}>{issue.reason} · 由 {issue.owner} 处理</p>)}
        </div>}
    </>}
    <div className="form-actions"><Button type="submit" disabled={busy || invalid}>{action === 'ticket' ? '提交改进工单' : action === 'dismiss' ? '忽略本次反馈' : '确认'}</Button></div>
  </form></Modal>;
}
