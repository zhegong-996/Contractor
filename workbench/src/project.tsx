import { useEffect, useRef, useState } from 'react';
import { Dropdown } from 'antd';
import { ArrowRight, BookOpen, ChevronDown, Clipboard, Download, FolderKanban, GitBranch, Link2, MessageSquare, Plus, Plug2 } from 'lucide-react';
import { ProjectPermissions } from './access-settings.tsx';
import { roleLabel } from './platform-access.tsx';
import { api, uid, useData, useTickets, type Channels, type FigmaSourceStatus, type GitHubConnection, type Imported, type Resource } from './api.ts';
import { TicketPicker } from './components/ticket-picker.tsx';
import { go, projectWorkRoute, routeFor, type PageProps } from './navigation.ts';
import { AgentOptions } from './creation.tsx';
import { Receipts } from './agents.tsx';
import { ProjectRoutingPanel } from './operations-settings.tsx';
import { ProjectRegression } from './project-regression.tsx';
import { TopicContactSettings } from './topic-contacts.tsx';
import { SourceLog } from './project-controls.tsx';
import { DeliverySetup } from './project-delivery-setup.tsx';
import { ProjectPlansPanel } from './project-plans.tsx';
import { Button } from './components/button.tsx';
import { Input } from './components/input.tsx';
import { TabsContent } from './components/page-tabs.tsx';
import { Markdown } from './markdown.tsx';
import { Avatar, date, Empty, Ext, Failure, Field, Loading, MaterialIcon, Modal, PageTabs, Pill, Section, short, Source,
  TicketStatus, TopicOptions, topicName, useActions, useMediaQuery, useStored, Version } from './ui.tsx';

const tabs = [['structure', '项目结构'], ['sources', '资料与连接'], ['plans', '目标与例行'], ['template', '项目模板'], ['regression', '回归评估'], ['usage', '用量'],
  ['settings', '项目设置'], ['routing', '职责与路由']] as const;
export function ProjectPage(props: PageProps) {
  const { project, route } = props;
  const shown = tabs.filter(([id]) => (!['settings', 'routing'].includes(id) || project.maintain)
    && (!['plans', 'template'].includes(id) || project.mayStart));
  const tab = shown.find(([id]) => id === route.tab)?.[0] ?? 'structure';
  const small = useMediaQuery('(max-width: 660px)');
  const compact = useMediaQuery('(max-width: 1080px)');
  const primary = small ? ['structure', 'sources'] : compact
    ? ['structure', 'sources', 'settings'] : ['structure', 'sources', 'plans', 'settings', 'routing'];
  const visible = small && !primary.includes(tab) ? ['structure', tab] : primary;
  const items = shown.filter(([id]) => visible.includes(id) || id === tab);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      setOpen(false);
      root.current?.querySelector<HTMLButtonElement>('.project-tools')?.focus({ preventScroll: true });
    };
    document.addEventListener('keydown', escape, true);
    return () => document.removeEventListener('keydown', escape, true);
  }, [open]);
  const more = <Dropdown classNames={{ root: 'project-more' }} autoFocus trigger={['click']} open={open} onOpenChange={setOpen} placement="bottomRight"
    menu={{ items: shown.filter(([key]) => !visible.includes(key)).map(([key, label]) => ({
      key, label: <a href={routeFor(project.id, 'project', undefined, key)}>{label}</a>,
    })), selectedKeys: [tab], onClick: () => setOpen(false) }}>
    <Button className="project-tools" size="sm" variant="ghost" aria-haspopup="menu" aria-expanded={open} aria-label="更多项目工具">
      更多<ChevronDown size={15} />
    </Button>
  </Dropdown>;
  return <div className="page-scroll"><div className="project-page" ref={root}>
    <header className="object-header"><div className="object-emblem"><FolderKanban size={25} /></div>
      <div className="min-w-0"><h1>{project.title}</h1><div className="object-meta"><span>{project.members.length} 位成员</span>
        <span>{project.topics.length} 个主题</span><span>{project.resources.filter(r => r.state === 'bound').length} 个来源</span></div></div>
      <div className="actions object-action">
        <a className="text-button" href={routeFor(project.id, 'chat', undefined, 'project')}><MessageSquare size={16} />项目讨论</a>
      </div>
    </header>
    {['settings', 'routing'].includes(route.tab ?? '') && !project.maintain && <Failure error={new Error('当前账号没有项目设置权限。')} />}
    <PageTabs label="项目详情" value={tab} items={items} extra={more} onChange={value => go(project.id, 'project', undefined, value)}>
      <TabsContent value="structure" className="detail-stack"><Structure {...props} /></TabsContent>
      <TabsContent value="sources" className="detail-stack"><Sources {...props} /></TabsContent>
      <TabsContent value="plans" className="detail-stack"><ProjectPlansPanel project={project.id} maintain={project.maintain} /></TabsContent>
      <TabsContent value="template" className="detail-stack"><ProjectTemplatePanel project={project} /></TabsContent>
      <TabsContent value="regression" className="detail-stack"><ProjectRegression project={project} /></TabsContent>
      <TabsContent value="usage" className="detail-stack"><Receipts project={project.id} /></TabsContent>
      {project.maintain && <TabsContent value="settings" className="detail-stack"><ProjectPermissions project={project.id} actor={props.workspace.actor}
        afterTransfer={() => go(project.id, 'project', undefined, 'structure')} /></TabsContent>}
      {project.maintain && <TabsContent value="routing" className="detail-stack"><ProjectRoutingPanel project={project.id} /></TabsContent>}
    </PageTabs>
  </div></div>;
}

function ProjectTemplatePanel({ project }: { project: PageProps['project'] }) {
  const { run, busy } = useActions();
  return <Section title="项目模板">
    <p className="muted-text">模板保留目标、主题结构、审批阶段、例行任务与模型路线。成员、凭据、交付仓库、额度和指定原工单的续办任务不导出。导入人负责审批，例行任务须在新项目核对后启用。</p>
    <div className="actions">
      <Button variant="outline" disabled={busy} onClick={() => void run(async () => {
        const data = await api<{ title?: string; kind: string } & object>('project/' + project.id + '/template');
        if (!data) return;
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url; anchor.download = project.id + '-template.json';
        anchor.click(); URL.revokeObjectURL(url);
      }, '模板已导出')}><Download size={15} />导出模板</Button>
    </div>
    <p className="muted-text">导出文件可在「新建项目」时导入，按模板生成目标、主题与配置。</p>
  </Section>;
}

function Structure({ workspace, project, openTask }: PageProps) {
  const related = workspace.projects.filter(p => p.parent === project.id || project.relatedProjects.includes(p.id) || p.id === project.parent);
  const [open, show] = useState(false);
  const [newTopicId, setNewTopicId] = useState('');
  const [agentForm, setAgentForm] = useState(false);
  const [contactTopic, setContactTopic] = useState<string>();
  const own = workspace.ownAgents.filter(item => !item.projects.includes(project.id));
  const projectAgents = workspace.agents.filter(item => item.projects.includes(project.id));
  const { busy, run } = useActions();
  const work = useTickets({ project: project.id, purpose: 'work', limit: 6 }, true, 4000);
  const goals = project.goals.filter(g => !g.done);
  const needsYou = workspace.needsYou.filter(d => d.actionable && d.project === project.id);
  return <>
    {(!!goals.length || !!needsYou.length) && <div className="project-brief">
      {goals.length > 0 && <a href={routeFor(project.id, 'project', undefined, 'plans')}>
        当前目标 · {goals[0]!.title}{goals.length > 1 && ' 等 ' + goals.length + ' 项'}</a>}
      {!!needsYou.length && <a href={routeFor(project.id, 'inbox') + '?scope=project'}>本项目待我处理 · {needsYou.length}<ArrowRight size={15} /></a>}
    </div>}
    {!!related.length && <Section title="项目关系">{related.map(p => <a className="record-row" key={p.id} href={routeFor(p.id, 'project')}>
      <GitBranch size={16} /><strong>{p.title}</strong><span>{p.parent === project.id ? '子项目' : p.id === project.parent ? '上级项目' : '关联项目'}</span><ArrowRight size={15} />
    </a>)}</Section>}
    <Section title="主题" action={project.maintain ? <Button variant="outline" size="sm" onClick={() => {
      setNewTopicId('topic-' + uid().replaceAll('-', '').slice(0, 12)); show(true);
    }}><Plus />新建主题</Button> : undefined}>
      {project.topics.length ? project.topics.map(topic => <div className="topic-row" key={topic.id} data-child={!!topic.parent}>
        <a className="topic-name" href={routeFor(project.id, 'chat', topic.id)}>
          <MessageSquare size={16} /><strong>{topic.title}</strong>{topic.parent && <small>{topicName(project, topic.parent)}</small>}
        </a>
        <a className="text-button" href={projectWorkRoute(project.id, topic.id)}>查看工单<ArrowRight size={14} /></a>
        {project.mayDispatch && <Button size="sm" variant="ghost" onClick={() => openTask({ topic: topic.id })}>发起</Button>}
        {project.maintain && <Button size="sm" variant="ghost" onClick={() => setContactTopic(topic.id)}>配置咨询</Button>}
      </div>) : <p className="muted-text">暂无主题。</p>}
    </Section>
    <Section title="项目工单" action={<a className="text-button" href={projectWorkRoute(project.id)}>全部工单 <ArrowRight size={15} /></a>}>
      {work.error ? <Failure error={work.error} retry={() => void work.refetch()} /> : work.isPending ? <Loading />
        : work.rows.length ? work.rows.map(item => <a className="project-ticket-row" href={routeFor(project.id, 'work', item.id)} key={item.id}>
          <strong title={short(item.id)}>{item.title}</strong>
          {item.work.version && <Version version={item.work.version} />}<TicketStatus ticket={item} />
        </a>) : <p className="muted-text">暂无工单。</p>}
    </Section>
    <Section title="项目成员">
      <div className="member-grid">{project.members.map(m => <div className="member" key={m.name}><Avatar avatar={m.avatar} value={m.name} />
        <div><strong title={m.name}>{m.displayName ?? m.name}</strong><small>{roleLabel[m.maintain ? 'maintainer' : m.mayCollaborate ? 'collaborator' : 'reader']}
          {m.responsibilities.length > 0 && ' · ' + m.responsibilities.map(r => workspace.functions.find(f => f.id === r)?.title ?? r).join('、')}</small>
          {m.bio && <p className="profile-bio">{m.bio}</p>}</div>
      </div>)}</div>
    </Section>
    <Section title="项目 Agent" action={project.mayStart && own.length ? <Button variant="outline" size="sm" onClick={() => setAgentForm(true)}><Plus />加入我的 Agent</Button> : undefined}>
      {!!projectAgents.length && <a className="text-button" href={routeFor(project.id, 'agents')}>
        查看 {projectAgents.length} 位 Agent 的分工与接入状态 <ArrowRight size={15} />
      </a>}
      {!projectAgents.length && <p className="muted-text">{own.length ? '选择「加入我的 Agent」授权本项目使用。' : project.mayStart ? '本项目还没有执行 Agent。请有执行设备的成员加入，暂时仍可讨论和整理资料。' : '暂无已加入的 Agent。'}</p>}
    </Section>
    {!projectAgents.length && !own.length && project.mayStart && <div className="actions">
      <a className="text-button" href="#/account?tab=workers">检查我的执行设备 <ArrowRight size={15} /></a>
      {workspace.canManageServices && <a className="text-button" href="#/platform?tab=models">查看模型连接</a>}
    </div>}
    {agentForm && <Modal title="加入我的 Agent" close={() => setAgentForm(false)}><form className="form" onSubmit={async event => {
      event.preventDefault(); const form = new FormData(event.currentTarget);
      if (await run(() => api('project/' + project.id + '/agent', { agent: form.get('agent') }), 'Agent 已加入')) setAgentForm(false);
    }}><Field label="我的 Agent"><select name="agent" required>{own.map(agent => <option key={agent.id} value={agent.id}>{agent.title}</option>)}</select></Field>
      <div className="form-actions"><Button disabled={busy} type="submit">加入</Button></div>
    </form></Modal>}
    {open && <Modal title="新建项目主题" close={() => show(false)}><form className="form" onSubmit={async e => {
      e.preventDefault(); const form = new FormData(e.currentTarget);
      if (await run(() => api('project/' + project.id + '/topic', { id: newTopicId,
        title: form.get('title'), parent: form.get('parent') || undefined }), '已新建主题')) show(false);
    }}><Field label="主题名称"><Input required name="title" maxLength={100} /></Field>
      {!!project.topics.length && <Field label="上级主题"><select name="parent"><TopicOptions project={project} empty="项目一级主题" /></select></Field>}
      <div className="form-actions"><Button type="submit" disabled={busy}>创建</Button></div>
    </form></Modal>}
    {contactTopic && <TopicContactSettings project={project} topic={contactTopic} close={() => setContactTopic(undefined)} />}
  </>;
}

function Sources({ project, workspace }: PageProps) {
  const [adding, setAdding] = useState(false);
  const { run, busy } = useActions();
  const github = useData<GitHubConnection[]>('project/' + project.id + '/github-connections', 5000);
  const figma = useData<FigmaSourceStatus[]>(project.importableSources.some(ref => ref.source === 'figma')
    ? 'project/' + project.id + '/figma-sources' : '', 5000);
  return <><Section title="项目来源" action={project.maintain ? <div className="actions">
    <Button size="sm" variant="outline" onClick={() => setAdding(true)}><Plus />关联资料</Button></div> : undefined}>
    {github.error && <Failure error={github.error} retry={() => void github.refetch()} />}
    {figma.error && <Failure error={figma.error} retry={() => void figma.refetch()} />}
    {project.resources.length ? project.resources.map(ref => <ResourceRow refInfo={ref} key={ref.ref} project={project}
      connection={ref.source === 'github' ? github.data?.find(repo => repo.repository === ref.externalId.toLowerCase()) : undefined}
      figma={!figma.error ? figma.data?.find(status => status.resource === ref.ref) : undefined}
      />)
      : <Empty title="暂无项目来源" icon={<Link2 />} />}
    {project.importableSources.length > 0 && <a className="text-button mt-3" href={routeFor(project.id, 'knowledge')}><BookOpen size={16} />在知识库接入正文 <ArrowRight size={15} /></a>}
    {adding && <Modal title="关联项目资料" close={() => setAdding(false)}><form className="form" onSubmit={async e => {
      e.preventDefault(); const data = new FormData(e.currentTarget);
      if (await run(() => api('project/' + project.id + '/reference', { source: data.get('source'), label: data.get('label'),
        url: data.get('url'), revision: data.get('revision') || undefined }), '项目资料已关联')) setAdding(false);
    }}>
      <Field label="来源类型"><select name="source"><option value="figma">Figma</option><option value="document">外部文档</option></select></Field>
      <Field label="名称"><Input name="label" required maxLength={100} /></Field>
      <Field label="资料链接"><Input name="url" type="url" required placeholder="https://…" /></Field>
      <p className="muted-text">关联链接供成员点回查看。同步正文需另行配置来源和读取授权。</p>
      <Field label="源版本（选填）"><Input name="revision" maxLength={120} /></Field>
      <div className="form-actions"><Button type="submit" disabled={busy}>关联</Button></div>
    </form></Modal>}
  </Section>
    {project.maintain && <SourceLog project={project.id} />}
    <DeliverySetup project={project} />
    {workspace.githubEnabled && <ChannelArchive project={project} />}</>;
}

function ChannelArchive({ project }: { project: PageProps['project'] }) {
  const data = useData<Channels>('channels', 4200);
  const notes = data.data?.archived.filter(item => item.project === project.id) ?? [];
  if (!notes.length && !data.error) return null;
  return <Section title="GitHub 归档">{data.error ? <Failure error={data.error} retry={() => void data.refetch()} />
    : notes.map(item => <article className="revision-note" key={item.id}>
      <div className="record-row"><strong>{item.member}</strong><span>{topicName(project, item.topic) ?? '项目记录'}</span>
        {item.url && <Ext href={item.url}>原消息</Ext>}</div><Markdown text={item.text} />
    </article>)}
  </Section>;
}

function ResourceRow({ refInfo, project, connection, figma }: { refInfo: Resource; project: PageProps['project']; connection?: GitHubConnection;
  figma?: FigmaSourceStatus }) {
  const { run, busy } = useActions();
  const reason = connection?.failure?.reason;
  const observe = (refInfo.source === 'figma' || refInfo.source === 'github') &&
    (project.observedSources.includes(refInfo.source) || figma?.observe);
  const pending = figma?.knowledgeState === 'candidate';
  const sourceOwner = project.importableSources.some(source => source.ref === refInfo.ref);
  const blocked = figma?.state === 'unavailable';
  return <div className="resource-row"><MaterialIcon /><div>
    <strong><Ext href={refInfo.url}>{refInfo.label}</Ext></strong>
    <div className="inline-meta"><Source channel={refInfo.source} />
      <span>{({ discussion: '讨论入口', reference: '参考资料', delivery: '交付仓库' })[refInfo.purpose]}</span>{refInfo.revision && <code>{short(refInfo.revision, 12)}</code>}</div>
    {connection && <div className="inline-meta">
      <Pill tone={connection.state === 'ready' ? 'green' : connection.state === 'unavailable' ? 'amber' : 'neutral'}>
        {({ ready: '同步正常', connecting: '等待首次同步', disabled: '未启用同步', unavailable: '同步异常' })[connection.state]}
      </Pill>
      {reason && <span>{({ network: '网络连接失败', 'rate-limit': 'GitHub 限流', access: '仓库访问失败', sync: '数据同步未完成' })[reason]}</span>}
      {connection.lastSuccessAt && <span>上次成功 {date(connection.lastSuccessAt, true)}</span>}
    </div>}
    {observe && <p className="source-note">仅观察 · 记录修订，未读取新正文。{project.maintain ? '可在下方同步设置恢复。' : '请项目维护人恢复同步。'}</p>}
    {blocked ? <p className="source-note" role="status">源站读取权限已失效。相关资料、派生知识和成果已隐藏，请资料负责人检查授权。</p>
      : figma && !observe && <div className="source-state">
        <div className="inline-meta"><span>{figma.state === 'verified' ? '已核对读取权限' : '等待核对读取权限'}</span>
          {figma.node && <span>节点 {figma.node}</span>}
          {figma.checkedAt && <time>{date(new Date(figma.checkedAt).toISOString(), true)}</time>}
        </div>
        {figma.adopted && <a href={routeFor(project.id, 'knowledge', figma.adopted.id, 'current')}>现行依据 · 修订 {figma.adopted.revision}</a>}
        {pending && figma.candidate && <div className="inline-meta">
          <a href={routeFor(project.id, 'knowledge', figma.candidate, 'review')}>核对候选 · 修订 {figma.revision}</a>
          <span>{figma.adopted ? '尚未替代现行依据' : '采用后才会用于新工单'}</span>
        </div>}
      </div>}
    {sourceOwner && refInfo.source === 'figma' && !observe && <Button size="sm" variant="ghost" disabled={busy} onClick={async () => {
      const result = await run(() => api<Imported>('project/' + project.id + '/knowledge-import', { resource: refInfo.ref }), '已核对来源版本');
      if (result) go(project.id, 'knowledge', result.id, result.state === 'published' ? 'current' : 'review');
    }}>{blocked ? '重新核对授权' : '核对源版本'}</Button>}
    </div>
    {project.maintain && refInfo.state === 'observe' && refInfo.purpose !== 'reference' && refInfo.source === 'github'
      ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => api('project/' + project.id + '/bind',
        { source: refInfo.source, externalId: refInfo.externalId }), '来源已绑定')}>确认绑定</Button>
      : blocked || observe || figma ? null : <Pill tone="neutral">{refInfo.state !== 'bound' ? '仅观察'
        : refInfo.purpose === 'reference' && !refInfo.syncConfigured ? '仅链接' : '已关联'}</Pill>}
  </div>;
}

export function AccountsPage({ workspace, embedded = false }: Pick<PageProps, 'workspace'> & { embedded?: boolean }) {
  const enabled = workspace.githubEnabled;
  const channels = useData<Channels>(enabled ? 'channels' : '', 3200);
  const [proofs, save] = useStored<Partial<Record<'github', string>>>('account-proof', {});
  const [unlink, setUnlink] = useState<Channels['accounts'][number]>();
  const { busy, run } = useActions();
  const content = <>
    {!enabled ? <Empty title="GitHub 绑定尚未启用" icon={<Plug2 />} />
      : channels.error ? <Failure error={channels.error} retry={() => void channels.refetch()} /> : !channels.data ? <Loading />
      : <div className="detail-stack">{(['github'] as const).map(provider => {
        const accounts = channels.data!.accounts.filter(a => a.provider === provider);
        const proof = channels.data!.proofs.find(p => p.provider === provider);
        return <Section key={provider} title="GitHub 账号"
          action={<Button variant="outline" size="sm" disabled={busy} onClick={async () => {
            const result = await run(() => api<{ command: string }>('channels/proof', { provider }));
            if (result) save({ ...proofs, [provider]: result.command });
          }}><Link2 />绑定账号</Button>}>
          {accounts.length ? accounts.map(a => <div className="record-row" key={a.namespace + a.id}>
            <Avatar value={a.label} /><strong>{a.label}</strong><Pill tone="green">已验证</Pill>
            <Button size="sm" variant="ghost" onClick={() => setUnlink(a)}>解除绑定</Button>
          </div>) : <p className="muted-text">暂无已绑定账号。</p>}
          {proof?.sender ? <div className="record-row"><span>{proof.sender.label} 已发来验证</span><Ext href={proof.url ?? undefined}>验证消息</Ext>
            <Button size="sm" disabled={busy} onClick={() => void run(() => api('channels/confirm', {
              provider, namespace: proof.sender!.namespace, id: proof.sender!.id,
            }), '账号已绑定')}>确认绑定</Button></div> : proof && proofs[provider] ? <div className="proof-box">
              <p>在项目已接入的 GitHub 仓库 Issue 下评论这条命令。</p>
              <code>{proofs[provider]}</code><Button size="sm" variant="ghost" onClick={() => void run(async () => {
                await navigator.clipboard.writeText(proofs[provider]!); return true;
              }, '已复制验证命令')}><Clipboard />复制</Button>
            </div> : null}
        </Section>;
      })}</div>}
    <div className="form-actions">
      <a className="muted-text text-sm" href="/licenses/components" target="_blank" rel="noopener noreferrer">组件许可</a>
      <a className="muted-text text-sm" href="/licenses/browser-dependencies" target="_blank" rel="noopener noreferrer">浏览器依赖许可</a>
    </div>
  {unlink && <Modal title="解除账号绑定" close={() => setUnlink(undefined)}><div className="form"><p>解除 {unlink.label} 后，此账号的新消息将无法以你的身份发起协作。</p>
    <div className="form-actions"><Button variant="destructive" disabled={busy} onClick={async () => {
      if (await run(() => api('channels/unlink', { provider: unlink.provider, namespace: unlink.namespace, id: unlink.id }), '账号绑定已解除')) setUnlink(undefined);
    }}>解除绑定</Button></div>
  </div></Modal>}
  </>;
  return embedded ? content : <div className="page-scroll"><div className="project-page">
    <header className="object-header"><div className="object-emblem"><Plug2 size={24} /></div><div><h1>连接与账号</h1></div></header>
    {content}
  </div></div>;
}
