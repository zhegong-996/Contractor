import { AlertTriangle, ArrowLeft, Bot, ChevronRight, Cpu, Laptop, Layers, ListChecks, MessageSquare, Play, ReceiptText, Route as Routing, ShieldCheck } from 'lucide-react';
import { api, useData, useTickets, type Agent, type Usage } from './api.ts';
import { agentSettingsRoute, go, routeFor, type PageProps } from './navigation.ts';
import { TabsContent } from './components/page-tabs.tsx';
import { Button } from './components/button.tsx';
import { Avatar, date, Empty, Failure, Loading, PageTabs, Pill, SearchBox, Section, Segments, TicketStatus, useActions, useSessionScroll, useStored } from './ui.tsx';
import { AgentMemory, AgentOperations } from './agent-operations.tsx';
import { AgentLibrary } from './agent-library.tsx';
import { executionTargetState, useExecutionTargets } from './execution-target.tsx';
import { WorkerHarness } from './worker-harness.tsx';

const agentTabs = [['profile', '职责与委托'], ['memory', '项目知识'], ['receipts', '执行与费用']] as const;
export function AgentsPage(props: PageProps) {
  const { workspace, project, route } = props;
  const tab = route.item ? undefined : route.tab;
  const library = tab === 'library' && workspace.octopEnabled;
  const catalogue = tab !== 'devices' && tab !== 'budgets' && !library;
  return <div className="agent-workspace">
    <nav className="agent-navigation" aria-label="Agent 配置入口">
      <a className="text-button" href={routeFor(project.id, 'agents')} aria-current={catalogue ? 'page' : undefined}><Bot size={16} />项目 Agent</a>
      <a className="text-button" href={agentSettingsRoute('agent', project.id)}><Bot size={16} />个人 Agent</a>
      {workspace.canManageServices && <a className="text-button" href={agentSettingsRoute('router', project.id)}><Routing size={16} />平台 Router</a>}
      <a className="text-button" href={agentSettingsRoute('workers', project.id)}><Laptop size={16} />我的 Worker</a>
    </nav>
    {tab === 'devices' || tab === 'budgets' ? <AgentOperations {...props} page={tab} />
      : library ? <AgentLibrary {...props} />
      : <ProjectAgentCatalog {...props} />}
  </div>;
}

function availability(agent: Agent, project: string, targets: ReturnType<typeof useExecutionTargets>) {
  if (!agent.enabled) return { text: '暂停接单', tone: 'neutral' } as const;
  if (!agent.executionCapabilities.available) return { text: agent.executionCapabilities.reason ?? '待配置', tone: 'amber' } as const;
  if (!agent.activeProjects.includes(project)) return { text: '所有者无项目执行权限', tone: 'amber' } as const;
  const state = executionTargetState(targets, agent, '');
  if (!agent.executionCapabilities.remote && !state.policy?.primary) return { text: '已接入', tone: 'green' } as const;
  if (targets.routes.error || targets.devices.error) return { text: '设备待核对', tone: 'amber' } as const;
  if (!state.ready && targets.routes.fetchStatus === 'idle') return { text: '已登记', tone: 'neutral' } as const;
  if (!state.ready) return { text: '核对设备中', tone: 'neutral' } as const;
  if (!state.choices.length) return { text: '待接入设备', tone: 'amber' } as const;
  const candidates = state.implied ? [state.implied] : state.choices;
  if (candidates.some(row => row.readyAgents.includes(agent.id))) return { text: state.needsChoice ? '可选设备' : '设备就绪', tone: 'green' } as const;
  if (candidates.some(row => row.claimsPaused)) return { text: '设备暂停接单', tone: 'amber' } as const;
  return { text: candidates.some(row => row.online) ? '运行环境待核对' : '设备离线', tone: 'amber' } as const;
}

function ProjectAgentCatalog(props: PageProps) {
  const { workspace, project, route } = props;
  const [query, search] = useStored('agents-search:' + project.id, '');
  const [scope, setScope] = useStored('agents-scope:' + project.id, 'all');
  const all = workspace.agents.filter(agent => agent.projects.includes(project.id));
  const targets = useExecutionTargets(all.some(a => a.executionCapabilities.registerDevice) && project.mayStart ? project.id : undefined);
  const scroll = useSessionScroll(['agents', project.id, scope, query].join('/'), { ready: !route.item });
  const names = new Map(project.members.map(member => [member.name, member.displayName ?? member.name]));
  const roles = new Map(workspace.functions.map(duty => [duty.id, duty.title]));
  const label = (rule: typeof project.dispatch[number]) => project.topics.find(t => t.id === rule.topic)?.title ?? '全项目';
  const active = new Set(all.filter(a => a.activeProjects.includes(project.id)).map(a => a.id));
  const missing = project.dispatch.filter(rule => ![rule.agent, ...(rule.alternates ?? [])].some(id => active.has(id)));
  const selected = all.find(agent => agent.id === route.item);
  const shown = all.filter(a => (scope === 'all' || a.owner === workspace.actor)
    && [a.title, a.owner, names.get(a.owner), roles.get(a.function), a.capability].join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  if (route.item) return <div className="page-scroll" key={route.item}>
    <div className="agent-directory agent-inspector">
      <a className="text-button" href={routeFor(project.id, 'agents')}><ArrowLeft size={16} />项目 Agent</a>
      {selected ? <AgentDetail key={selected.id} agent={selected} targets={targets} {...props} />
        : <Empty title="这位 Agent 不在当前项目或你无权查看" />}
    </div>
  </div>;
  return <div className="page-scroll" {...scroll}><section className="agent-directory" aria-label="项目 Agent 列表">
    <div className="directory-top">
      <h1>项目分工</h1>
      <div className="actions">
        {workspace.octopEnabled && <a className="text-button" href={routeFor(project.id, 'agents', undefined, 'library')}><Layers size={15} />专家与技能</a>}
        <a className="text-button" href={routeFor(project.id, 'agents', undefined, 'devices')}><Cpu size={15} />项目设备</a>
        <a className="text-button" href={routeFor(project.id, 'agents', undefined, 'budgets')}><ReceiptText size={15} />{project.maintain ? '额度管理' : '查看额度'}</a>
        {project.maintain && <a className="text-button" href={routeFor(project.id, 'project', undefined, 'routing')}><Routing size={15} />调整分工</a>}
      </div>
    </div>
    {(!!missing.length || !project.dispatch.length) && <div className="info-callout">
      <AlertTriangle size={16} />
      <span>{missing.length ? '暂无可接单的成员 · ' + missing.map(rule => label(rule) + '的' + (roles.get(rule.function) ?? '指定职责')).join('、')
        : '还未安排默认牵头人。' + (all.length ? '发起时可自行选择。' : '可先在项目会话讨论。')}</span>
    </div>}
    {!!all.length && <div className="directory-filters">
      <Segments label="Agent 范围" items={[[ 'all', '全部' ], [ 'mine', '我负责的' ]]} value={scope} onChange={setScope} />
      <SearchBox label="搜索 Agent、职责或负责人" value={query} onChange={search} />
    </div>}
    {shown.map(agent => {
      const duties = project.dispatch.flatMap(rule => rule.agent === agent.id ? [label(rule) + '牵头']
        : rule.alternates?.includes(agent.id) ? [label(rule) + '后备'] : []);
      const duty = roles.get(agent.function);
      const roleText = [duty === agent.title ? '' : duty, ...duties].filter(Boolean).join(' · ');
      const status = availability(agent, project.id, targets);
      return <a className="directory-member" key={agent.id} href={routeFor(project.id, 'agents', agent.id)}>
        <Avatar value={agent.title} kind="agent" />
        <div className="directory-name"><strong>{agent.title}</strong><small>{names.get(agent.owner) ?? agent.owner} · {engineName(agent.engine)}</small></div>
        <div className="directory-role">{roleText && <span>{roleText}</span>}<small>{agent.capability}</small></div>
        <Pill tone={status.tone}>{status.text}</Pill>
        <ChevronRight size={16} aria-hidden />
      </a>;
    })}
    {!shown.length && <Empty title={all.length ? '没有匹配的 Agent' : '本项目还没有执行 Agent'} icon={<Bot />} action={all.length ? <Button variant="outline" onClick={() => { search(''); setScope('all'); }}>显示全部</Button>
        : project.mayStart && <a className="text-button" href={routeFor(project.id, 'project')}>前往项目添加执行成员</a>} />}
  </section></div>;
}

function engineName(engine: string) {
  return ({ codex: 'Codex', claude: 'Claude Code', cursor: 'Cursor', acp: 'ACP', command: '命令行', octop: 'Octop 只读专家' } as Record<string,string>)[engine] ?? engine;
}
function AgentDetail({ agent, project, workspace, route, openTask, targets }: PageProps & { agent: Agent; targets: ReturnType<typeof useExecutionTargets> }) {
  const status = availability(agent, project.id, targets);
  const { run, busy } = useActions();
  const active = route.tab === 'receipts' || route.tab === 'memory' ? route.tab : 'profile';
  const mine = agent.kind === 'personal' && agent.owner === workspace.actor;
  const role = workspace.functions.find(f => f.id === agent.function);
  const duties = project.dispatch.filter(rule => rule.agent === agent.id || rule.alternates?.includes(agent.id));
  const assigned = useTickets({ project: project.id, agent: agent.id, limit: 12 }, active === 'profile', 5000).rows;
  const topics = project.topics.filter(topic => topic.consultants.includes(agent.id));
  return <div className="agent-detail">
    <header className="object-header"><div className="object-emblem"><Bot size={26} /></div>
      <div className="min-w-0"><h1>{agent.title}</h1><div className="object-meta">
        <Pill tone={status.tone}>{status.text}</Pill>
        <span>{agent.kind === 'personal' ? '成员执行 Agent' : '专项 Agent'}</span><span>所有者 {agent.owner}</span>
      </div></div>
      {project.mayDispatch && agent.activeProjects.includes(project.id) && <Button size="sm" className="object-action" onClick={() => openTask({ agent: agent.id, personal: mine })}>
        <Play />{mine ? '发起只读代办' : '发起委托'}</Button>}
    </header>
    <PageTabs label="Agent 详情" items={agentTabs} value={active} onChange={tab => go(project.id, 'agents', agent.id, tab)}>
      <TabsContent value="profile" className="detail-stack reading">
        <Section title="职责"><p>{agent.capability}</p>
          <dl className="facts"><dt>项目职责</dt><dd>{role?.title ?? agent.function}</dd></dl>
          {duties.map(rule => <div className="record-row" key={(rule.topic ?? '') + rule.function}>
            <span>{project.topics.find(topic => topic.id === rule.topic)?.title ?? '全项目'} · {rule.agent === agent.id ? '牵头' : '后备'}</span>
            {rule.decider && <small>决策人 {rule.decider}</small>}
          </div>)}
          {agent.canManage && <Button size="sm" variant="outline" disabled={busy}
            onClick={() => void run(() => api('agent/' + agent.id, { active: !agent.enabled }), agent.enabled ? '已在所有项目暂停接单' : '已恢复接单')}>
            <ShieldCheck />{agent.enabled ? '暂停接单' : '启用接单'}{agent.projects.length > 1 && '（所有项目）'}
          </Button>}
        </Section>
        <Section title="运行与模型">
          <dl className="facts">
            <dt>运行引擎</dt><dd>{engineName(agent.engine)}</dd>
            <dt>默认模型</dt><dd>{agent.model ?? '未配置'}</dd>
            <dt>执行位置</dt><dd>{agent.executionCapabilities.remote
              ? <a className="text-button" href={routeFor(project.id, 'agents', undefined, 'devices')}>查看项目执行设备</a>
              : agent.executionCapabilities.available ? '工作台主机' : agent.executionCapabilities.reason}</dd>
          </dl>
          {project.maintain && <a className="text-button" href={routeFor(project.id, 'project', undefined, 'routing')}>配置本项目的职责、主备模型与设备</a>}
        </Section>
        {project.mayStart && (project.maintain || agent.owner === workspace.actor) && ['codex', 'claude', 'acp'].includes(agent.engine)
          && <WorkerHarness project={project.id} agent={agent.id} />}
        {!!topics.length && <Section title="主题咨询">{topics.map(topic => <div className="record-row" key={topic.id}>
          <a className="text-button" href={routeFor(project.id, 'chat', topic.id) + '?agent=' + encodeURIComponent(agent.id)}><MessageSquare size={15} />{topic.title}</a>
        </div>)}</Section>}
        <Section title="项目工单" action={<a className="text-button" href={routeFor(project.id, 'work')}><ListChecks size={15} />全部工单</a>}>
          {assigned.length ? assigned.slice(0, 12).map(t => <div className="record-row" key={t.id}>
            <a href={routeFor(project.id, 'work', t.id)}>{t.title}</a><TicketStatus ticket={t} /><span className="muted-text">第 {t.work.version ?? 1} 版</span>
          </div>) : <p className="muted-text">当前没有分配给该 Agent 的工单。</p>}
        </Section>
      </TabsContent>
      <TabsContent value="memory" className="detail-stack reading"><AgentMemory project={project.id} agent={agent.id} /></TabsContent>
      <TabsContent value="receipts" className="detail-stack reading"><Receipts project={project.id} agent={agent.id} /></TabsContent>
    </PageTabs>
  </div>;
}

export function Receipts({ project, agent }: { project: string; agent?: string }) {
  const data = useData<Usage>('project/' + project + '/usage', 4000);
  if (data.error) return <Failure error={data.error} retry={() => void data.refetch()} />;
  if (!data.data) return <Loading />;
  const facts = data.data;
  const rows = facts.attempts.filter(r => !agent || r.agent === agent).slice().reverse();
  const measured = agent ? rows.reduce((sum, r) => sum + (r.usage?.input ?? 0) + (r.usage?.output ?? 0), 0) : facts.input + facts.output;
  const unknown = agent ? rows.filter(r => r.billing?.status !== 'reported').length : facts.unpriced;
  const amount = agent ? rows.reduce((sum, r) => sum + (r.billing?.amount ?? 0), 0) : facts.billing.knownAmount;
  return <Section title="用量回执">
    {!!facts.alerts?.length && <div className="detail-stack">
      {facts.alerts.slice(0, 8).map(alert => <div className="info-callout" key={alert.key}>
        <AlertTriangle size={16} /> <span><strong>{alert.level === 'critical' ? '额度严重不足' : '额度提醒'} · {date(alert.at)}</strong><br />{alert.detail}</span>
      </div>)}
    </div>}
    <div className="receipt-stats">
      <div><small>已记录 Token</small><strong>{measured.toLocaleString('zh-CN')}</strong></div>
      <div><small>{unknown ? '已知金额小计' : '已回报金额'}</small><strong>{unknown && amount === 0 ? '未回报' : '$' + Number(amount.toFixed(6)).toLocaleString('en-US')}</strong></div>
      <div><small>缺少金额的尝试</small><strong>{unknown}</strong></div>
    </div>
    {unknown > 0 && <p className="muted-text">部分执行未返回金额，总费用暂不可核对。</p>}
    {rows.length ? <div className="receipts-table"><table><thead><tr><th>执行</th><th>委托与所有者</th><th>模型</th><th>用量</th><th>金额 USD</th></tr></thead>
      <tbody>{rows.map(r => {
        const reported = r.modelReceipt && 'reported' in r.modelReceipt ? r.modelReceipt.reported : undefined;
        return <tr key={r.run + ':' + r.attempt}>
        <td>#{r.run} / {r.attempt}<small>{({ done: '完成', failed: '失败', cancelled: '取消', nothing: '已完成' } as Record<string,string>)[r.outcome] ?? r.outcome}</small></td>
        <td>{r.delegatedBy} → {r.owner}</td>
        <td>{reported ?? r.model ?? '未知'}<small>{reported ? 'CLI 回报' : '配置记录'}</small></td>
        <td>{r.usage ? ((r.usage.input ?? 0) + (r.usage.output ?? 0)).toLocaleString('zh-CN') : '未回报'}</td>
        <td>{r.billing?.amount ?? '未回报'}</td>
      </tr>; })}</tbody></table></div> : <Empty title="暂无执行回执" icon={<ReceiptText />} />}
  </Section>;
}
