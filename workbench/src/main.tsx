import { draftBelongsHere, writeStoredValue } from './drafts.ts';
import { WorkspaceSearch } from './workspace-search.tsx';
import { Provider as MotionProvider } from '@rc-component/motion';
import { Component, type ReactNode, lazy, Suspense, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { Breadcrumb, ConfigProvider, Drawer, Layout, Menu as NavigationMenu, Tabs, type ConfigProviderProps } from 'antd';
import zhCN from 'antd/es/locale/zh_CN.js';
import { ArrowLeft, ArrowRight, BookOpen, Bot, ChevronDown, ChevronRight, CircleCheck, FileUp, FolderKanban, Inbox, ListChecks, LogOut, Menu, MessageSquare, PanelLeftClose, PanelLeftOpen, Plus, ShieldCheck, UserRound } from 'lucide-react';
import { api, ApiError, mayKeepStale, uid, useData, type Overview, type ProjectTemplate, type Session } from './api.ts';
import { ActionContext, Avatar, Empty, Failure, Field, IconButton, Loading, Logo, Modal, useActions, useMediaQuery, useMobileLayout, useStored } from './ui.tsx';
import { Button } from './components/button.tsx';
import { Input } from './components/input.tsx';
import { preference, savePreference, WorkspaceSidebar } from './components/workspace-sidebar.tsx';
import { chatLocations, type ChatPosition, type RecentWork, go, personalChatRoute, routeFor, settingsRoute, titles, useRoute, type PageProps, type TaskPreset } from './navigation.ts';
import { Composer } from './creation.tsx';
import { forest, type Branch } from './hierarchy.ts';
import { workbenchTheme } from './components/theme.ts';
const inviteRoute = /^#\/activate\/([a-f0-9]{64})$/;
let activation = inviteRoute.exec(location.hash)?.[1];
if (activation) history.replaceState(null, '', '/');
// Pasting a link into an existing tab can change just the fragment, without loading the login screen.
window.addEventListener('hashchange', () => {
  if (inviteRoute.test(location.hash)) location.reload();
});
if ('serviceWorker' in navigator && window.isSecureContext) {
  void navigator.serviceWorker.register('/sw.js').catch(() => { /* Browser mode remains available. */ });
}
import 'virtual:workbench-antd.css';
import './style.css';
import './saas.css';
import './mobile.css';
import './collaboration.css';

const WorkPage = lazy(() => import('./work.tsx').then(page => ({ default: page.WorkPage })));
const InboxPage = lazy(() => import('./inbox.tsx').then(page => ({ default: page.InboxPage })));
const ChatPage = lazy(() => import('./chat.tsx').then(page => ({ default: page.ChatPage })));
const PersonalChatPage = lazy(() => import('./personal-chat.tsx').then(page => ({ default: page.PersonalChatPage })));
const KnowledgePage = lazy(() => import('./knowledge.tsx').then(page => ({ default: page.KnowledgePage })));
const AgentsPage = lazy(() => import('./agents.tsx').then(page => ({ default: page.AgentsPage })));
const ProjectPage = lazy(() => import('./project.tsx').then(page => ({ default: page.ProjectPage })));
const AccountsPage = lazy(() => import('./project.tsx').then(page => ({ default: page.AccountsPage })));
const GlobalSettings = lazy(() => import('./access-settings.tsx').then(page => ({ default: page.GlobalSettings })));
const HomePage = lazy(() => import('./home.tsx').then(page => ({ default: page.HomePage })));

const nav = [
  { key: 'inbox', icon: Inbox }, { key: 'work', icon: ListChecks },
  { key: 'chat', icon: MessageSquare },
  { key: 'agents', icon: Bot }, { key: 'knowledge', icon: BookOpen },
] as const;

function welcomeRoute(target: { project: string; topic?: string }) {
  return routeFor(target.project, 'chat', target.topic, target.topic ? undefined : 'project')
    + (target.topic ? '?' : '&') + 'welcome=1';
}

function Login({ session }: { session?: Session }) {
  const { busy, run, error } = useActions();
  const query = useQueryClient();
  const [invite, setInvite] = useState(activation);
  const passwordForm = <form className="form login-password" aria-label={invite ? '设置密码' : '账号登录'} onSubmit={async event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    await run(async () => {
      const password = form.get('password');
      if (invite && password !== form.get('confirm')) throw new Error('两次输入的密码不同，请重新确认。');
      type SignedIn = { username: string; project?: string; topic?: string; pending?: boolean };
      const account = invite ? await api<SignedIn>('account/activate', { token: invite, password })
        : await api<SignedIn>('login', { username: String(form.get('username')).trim(), password });
      activation = undefined;
      if (invite) window.location.replace(account.project ? welcomeRoute({ project: account.project, topic: account.topic })
        : account.pending ? '#/?joining=1' : '#/');
      query.setQueryData<Session>(['session'], { ...session, signedIn: true, actor: account.username });
      return account;
    });
  }}>
    {!invite && <Field label="账号"><Input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={32} /></Field>}
    <Field label={invite ? '设置密码' : '密码'}><Input name="password" autoComplete={invite ? 'new-password' : 'current-password'} type="password" required minLength={invite ? 8 : undefined} placeholder={invite ? '至少 8 位' : undefined} maxLength={300} /></Field>
    {invite && <Field label="确认密码"><Input name="confirm" type="password" autoComplete="new-password" required maxLength={300} /></Field>}
    {error && <Failure error={new Error(error)} />}
    <Button type="submit" loading={busy}>{invite ? '设置并进入工作台' : '登录'} <ArrowRight size={17} aria-hidden="true" /></Button>
    {invite ? <Button type="button" variant="ghost" onClick={() => { activation = undefined; setInvite(undefined); }}>返回登录</Button>
      : <p className="muted-text">首次使用或忘记密码？请向管理员获取一次性链接。</p>}
  </form>;
  return <main className="login-wrap">
    <section className="login-sheet" aria-labelledby="login-title">
      <div className="login-brand"><Logo /><span>Contractor</span>{session?.org && <small className="login-org">{session.org.name}</small>}</div>
      <h1 id="login-title">{invite ? '设置登录密码' : '登录工作台'}</h1>
      {passwordForm}
    </section>
  </main>;
}

function Navigation({ workspace, project, route, close, newProject, chatHref }: PageProps & { chatHref: string; close?: () => void; newProject: () => void }) {
  const signOut = useSignOut();
  const [expanded, setExpanded] = useState(true);
  const [profile, setProfile] = useState(false);
  const current = route.view;
  return <div className="sidebar-content">
    <a className="brand" href={routeFor(project.id, 'home')} onClick={close} aria-label="Contractor 工作台"
      title="工作台" aria-current={current === 'home' ? 'page' : undefined}><Logo /><span>Contractor</span></a>
    <nav className="sidebar-nav" aria-label="工作入口">
      <NavigationMenu mode="inline" selectedKeys={[current]} className="primary-navigation"
        items={nav.map(({ key, icon: Icon }) => ({ key, icon: <Icon size={17} />, title: titles[key],
          label: <a href={key === 'chat' ? chatHref : routeFor(project.id, key)} aria-current={current === key ? 'page' : undefined}>
            {titles[key]}{key === 'inbox' && workspace.actionCount > 0 && <span className="nav-count">{workspace.actionCount}</span>}
          </a> }))}
        onClick={({ key, domEvent }) => {
          if (domEvent.ctrlKey || domEvent.metaKey || domEvent.shiftKey || domEvent.altKey) return;
          domEvent.preventDefault();
          if (key === 'chat') window.location.hash = chatHref;
          else go(project.id, key as (typeof nav)[number]['key']);
          close?.();
        }} />
    </nav>
    <div className="project-nav">
      <div className="project-nav-heading">
        <button className="group-toggle" type="button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
          <span>项目</span><ChevronDown size={14} className={expanded ? '' : '-rotate-90'} />
        </button>
        {workspace.canCreateProject && <IconButton label="新建项目" className="project-create" onClick={() => { close?.(); newProject(); }}><Plus /></IconButton>}
      </div>
      {expanded && <nav aria-label="可访问项目">{forest(workspace.projects, item => item.parent).map(branch =>
        <ProjectBranch key={branch.item.id} branch={branch} current={project.id} route={route.view} close={close} />)}</nav>}
    </div>
    <div className="sidebar-footer">
      {(workspace.canManageAccounts || workspace.canManagePointPolicy || workspace.canManageServices) &&
        <a className="nav-row" href={settingsRoute('platform', undefined, window.location.hash, project.id)} onClick={close}><ShieldCheck size={17} /><span>平台管理</span></a>}
      <a className="nav-row" href={settingsRoute('account', undefined, window.location.hash, project.id)} onClick={close}><UserRound size={17} /><span>个人设置</span></a>
      {profile && <div className="profile-menu">
        <Button variant="ghost" type="button" onClick={signOut}><LogOut />退出登录</Button>
      </div>}
      <button className="profile" aria-expanded={profile} type="button" onClick={() => setProfile(value => !value)} title={workspace.actor}>
        <Avatar avatar={workspace.actorProfile?.avatar} value={workspace.actor} />
        <span>{workspace.actorProfile?.displayName ?? workspace.actor}</span><ChevronDown size={14} />
      </button>
    </div>
  </div>;
}

function useSignOut() {
  const { run } = useActions();
  return () => void run(async () => {
    try { await api('logout', {}); }
    finally { window.dispatchEvent(new CustomEvent('contractor-session-expired', { detail: { signOut: true } })); }
  });
}

function ProjectBranch({ branch, current, route, close }: { branch: Branch<PageProps['project']>; current: string; route: PageProps['route']['view']; close?: () => void }) {
  const { item, children } = branch;
  const [expanded, setExpanded] = useStored('project-branch:' + item.id, true);
  return <div className="project-tree-branch">
    <div className="project-tree-row">
      {children.length > 0 && <button type="button" className="tree-toggle" aria-expanded={expanded}
        aria-label={(expanded ? '收起' : '展开') + item.title + '的子项目'} onClick={() => setExpanded(!expanded)}>
        {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>}
      <a className="nav-row project-row" href={routeFor(item.id, 'project')}
        aria-current={item.id === current && route === 'project' ? 'page' : undefined}
        data-selected={item.id === current || undefined} onClick={close}>
        <FolderKanban size={16} /><span title={item.title}>{item.title}</span>{item.id === current && <i className="selection-dot" />}
      </a>
    </div>
    {expanded && children.length > 0 && <div className="project-tree-children">{children.map(child =>
      <ProjectBranch key={child.item.id} branch={child} current={current} route={route} close={close} />)}</div>}
  </div>;
}

function NewProject({ workspace, close }: { workspace: Overview; close: () => void }) {
  const { run, busy } = useActions();
  const [nonce] = useState(uid);
  const [template, setTemplate] = useState<ProjectTemplate>();
  const [templateName, setTemplateName] = useState('');
  const [templateError, setTemplateError] = useState('');
  const [reading, setReading] = useState(false);
  const uploadVersion = useRef(0);
  const upload = useRef<HTMLInputElement>(null);
  const browse = useRef<HTMLButtonElement>(null);
  async function readTemplate(file?: File) {
    const version = ++uploadVersion.current;
    setTemplate(undefined);
    setTemplateError('');
    setTemplateName(file?.name ?? '');
    setReading(!!file);
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as ProjectTemplate;
      if (parsed?.kind !== 'contractor-project-template' || parsed.version !== 1)
        throw new Error();
      if (version === uploadVersion.current) setTemplate(parsed);
    } catch {
      if (version === uploadVersion.current) setTemplateError('无法导入，请选择 Contractor 导出的项目模板。');
    } finally {
      if (version === uploadVersion.current) setReading(false);
    }
  }
  const parents = workspace.projects.filter(project => project.maintain);
  return <Modal title="新建项目" close={close}><form className="form" onSubmit={async event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (busy || reading || templateError) return;
    const result = await run(() => api<{ id: string }>('project', {
      nonce, title: String(form.get('title')).trim(), parent: form.get('parent') || undefined,
      firstTopic: String(form.get('firstTopic')).trim() || undefined,
      ...(template ? { template } : {}),
    }), '项目已创建');
    if (result) { go(result.id, 'project', undefined, 'structure'); close(); }
  }}><fieldset className="form dispatch-fields" disabled={busy}>
    <Field label="项目名称"><Input name="title" autoFocus maxLength={100} required /></Field>
    <Field label="首个主题（选填）"><Input name="firstTopic" maxLength={100} /></Field>
    <div className="field"><span>项目模板（选填）</span>
      <div className="actions">
        <input hidden ref={upload} type="file" aria-label="项目模板" accept="application/json,.json" disabled={busy}
          onChange={event => void readTemplate(event.target.files?.[0])} />
        <button ref={browse} type="button" className="upload-row" onClick={() => upload.current?.click()}><FileUp size={15} /><span>{reading ? '正在读取…' : templateName || '选择模板文件'}</span></button>
      {templateName && <Button variant="ghost" size="sm" disabled={busy} onClick={() => {
        if (upload.current) upload.current.value = '';
        void readTemplate();
        browse.current?.focus();
      }}>移除模板</Button>}</div>
      {Array.isArray(template?.routines) && template.routines.length > 0 &&
        <p className="muted-text">导入的例行任务会暂停。创建后到「目标与例行」核对分工和执行时间，再按需启用。</p>}
      {templateError && <p className="form-error" role="alert">{templateError}</p>}
    </div>
    {!!parents.length && <Field label="上级项目"><select name="parent" required={!workspace.canCreateRootProject}>
      {workspace.canCreateRootProject && <option value="">独立项目</option>}
      {parents.map(project => <option value={project.id} key={project.id}>{project.title}</option>)}
    </select></Field>}
    <div className="form-actions"><Button loading={busy} disabled={busy || reading || !!templateError} type="submit">创建</Button></div>
  </fieldset></form></Modal>;
}

function Workspace({ retrySession }: { retrySession?: () => void }) {
  const overview = useData<Overview>('overview?catalog=1', 2600);
  const requested = useRoute();
  const signOut = useSignOut();
  const [collapsed, setCollapsed] = useState(() => preference('contractor-sidebar-collapsed') === 'true');
  const [offline, setOffline] = useState(!navigator.onLine);
  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  const narrow = useMobileLayout();
  const [drawer, setDrawer] = useState(false);
  useEffect(() => { if (!narrow) setDrawer(false); }, [narrow]);
  const [composer, setComposer] = useState<{ project: string; origin: string; preset: TaskPreset } | null>(null);
  const [creatingProject, setCreatingProject] = useState(false);
  const { error, clearError, run } = useActions();
  useEffect(() => { clearError(); }, [requested.project, requested.view, requested.item, requested.global, requested.tab]);
  const workspace = overview.data;
  const [awaiting, setAwaiting] = useStored('invitation:waiting', false);
  const waitingPage = window.location.hash === '#/?joining=1';
  useEffect(() => {
    if (!workspace) return;
    if (workspace.joinStatus === 'waiting') {
      if (!awaiting) setAwaiting(true);
      return;
    }
    if (!awaiting && !waitingPage) return;
    // Never pull a member out of a conversation, settings, a draft or an open project.
    const home = requested.view === 'home' && !requested.global && !requested.project && !requested.personalChat;
    if (!home || composer || creatingProject || drawer) return;
    const target = workspace.joinTarget;
    setAwaiting(false);
    if (target && workspace.projects.some(p => p.id === target.project)) window.location.replace(welcomeRoute(target));
    else if (waitingPage) window.location.replace('#/');
  }, [workspace, awaiting, waitingPage, requested.view, requested.global, requested.project, requested.personalChat, composer, creatingProject, drawer]);
  const activeProject = workspace?.projects.find(item => item.id === requested.project);
  const [lastWork, rememberWork] = useStored<RecentWork | undefined>('recent-work', undefined);
  const recentProject = activeProject ?? workspace?.projects.find(p => p.id === lastWork?.project) ?? workspace?.projects[0];
  // Gate during render. An effect alone would let the old request run its preview in the new project.
  const origin = window.location.hash;
  const composing = composer && recentProject?.mayDispatch && draftBelongsHere(composer, recentProject.id, origin)
    ? composer : null;
  useEffect(() => {
    if (composer && !composing) setComposer(null);
  }, [composer, composing]);
  useEffect(() => {
    if (!activeProject || requested.global) return;
    const view = requested.view === 'work' && requested.item ? 'ticket' : requested.view === 'chat'
      ? requested.personalChat ? requested.item ? 'personal' : undefined
        : requested.tab === 'project' || activeProject.topics.some(t => t.id === requested.item) ? 'discussion' : undefined
      : undefined;
    if (view && (lastWork?.project !== activeProject.id || lastWork.view !== view || lastWork.item !== requested.item))
      rememberWork({ project: activeProject.id, view, item: requested.item });
  }, [activeProject?.id, requested.view, requested.global, requested.personalChat, requested.item, requested.tab]);
  const [lastChat, rememberChat] = useStored<ChatPosition>('last-chat:' + (recentProject?.id ?? ''), {});
  useEffect(() => {
    if (!activeProject || requested.view !== 'chat') return;
    if (requested.personalChat) {
      if (lastChat.scope !== 'personal' || lastChat.personal !== requested.item)
        rememberChat({ ...lastChat, scope: 'personal', personal: requested.item });
    } else if (requested.item || requested.tab === 'project') {
      const topic = activeProject.topics.find(row => row.id === requested.item)?.id;
      if ((!requested.item || topic) && (lastChat.scope !== 'team' || lastChat.topic !== topic))
        rememberChat({ ...lastChat, scope: 'team', topic });
    }
  }, [activeProject?.id, requested.view, requested.personalChat, requested.item, requested.tab]);
  if (overview.error && (!workspace || !mayKeepStale(overview.error)))
    return <div className="app-placeholder"><Failure error={overview.error} retry={() => void overview.refetch()} /></div>;
  if (!workspace) return <Loading />;
  const reconnect = (overview.error || retrySession) && <div className="toolbar-error"><Failure error={new Error('工作台暂时无法刷新，编辑内容已保留。')}
    retry={retrySession ?? (() => void overview.refetch())} /></div>;
  if (requested.global) return <PageRecovery key={requested.global} section><Suspense fallback={<Loading />}>
    <GlobalSettings view={requested.global} tab={requested.tab} fromProject={requested.project} returnTo={requested.returnTo} status={reconnect} workspace={workspace} logout={signOut}
      connections={requested.global === 'account' && workspace.githubEnabled ? <AccountsPage workspace={workspace} embedded /> : undefined} />
  </Suspense></PageRecovery>;
  const targetProject = activeProject;
  if (!requested.personalChat && (requested.project || requested.reply) && !targetProject && requested.view !== 'home') return <main className="app-placeholder welcome-empty">
    <header><a className="brand" href="#/"><Logo /> Contractor</a><a className="text-button" href="#/account">个人设置</a></header>
    <div role="status">
      <Empty icon={<ShieldCheck />} title={requested.reply ? '当前账号无权打开这条主题回复' : '当前账号无权打开此项目'}
        description="请核对登录账号。如需加入项目，请联系项目维护人。"
        action={<a className="text-button" href="#/"><ArrowLeft size={16} />返回工作台</a>} />
    </div>
  </main>;
  const project = recentProject;
  const newProject = () => setCreatingProject(true);
  const projectModal = creatingProject && <NewProject workspace={workspace} close={() => setCreatingProject(false)} />;
  if (requested.personalChat && (!project || awaiting && !requested.project)) return <div className="standalone-chat">
    <header className="toolbar"><a className="text-button" href="#/"><ArrowLeft size={16} />返回工作台</a></header>
    <PageRecovery section><Suspense fallback={<Loading />}><PersonalChatPage workspace={workspace} conversation={requested.item} /></Suspense></PageRecovery>
  </div>;
  if (!project) return <div className="app-placeholder welcome-empty">
    <header><span className="brand"><Logo /> Contractor</span><div className="actions">
      <a className="text-button" href="#/account">个人设置</a>
      <Button variant="ghost" onClick={signOut}>退出登录</Button>
    </div></header>
    {error && <Failure error={new Error(error)} dismiss={clearError} />}
    <Empty icon={<FolderKanban />} title={workspace.joinStatus === 'waiting' ? '已申请加入项目' : workspace.joinStatus === 'declined'
      ? '这次加入申请未通过' : workspace.canCreateProject ? '开始第一个项目' : '还没有加入项目'}
      description={workspace.joinStatus === 'waiting' ? '项目维护人确认后，此页会自动打开项目。你也可以先去个人会话。'
        : workspace.canCreateProject ? '给项目和第一个讨论主题起个名字，就可以邀请团队一起工作。'
        : '把下方账号名发给项目维护人，请对方在「项目设置」里添加你。'}
      action={<div className="welcome-actions">
        {workspace.joinStatus !== 'waiting' && (workspace.canCreateProject
          ? <Button onClick={newProject}><Plus />新建项目</Button>
          : <div className="join-identity"><strong>{workspace.actor}</strong>
            {navigator.clipboard && <Button variant="outline" onClick={() => void run(async () => {
              try { await navigator.clipboard.writeText(workspace.actor); }
              catch { throw new Error('无法自动复制，请选中账号后手动复制。'); }
              return true;
            }, '已复制账号')}>复制账号名</Button>}
          </div>)}
        <div className="actions">
          <a className="text-button" href={personalChatRoute()}>个人会话</a>
          {(workspace.canManageAccounts || workspace.canManagePointPolicy || workspace.canManageServices) && <a className="text-button" href="#/platform">平台管理</a>}
        </div>
      </div>} />
    {projectModal}
  </div>;
  const route = { ...requested, view: narrow && requested.view === 'home' && !requested.project ? 'inbox' as const : requested.view, project: project.id, item: requested.item };
  const props = { workspace, project, route,
    inboxSync: { at: overview.dataUpdatedAt, delayed: offline || !!overview.error || !!retrySession },
    openTask: (preset: TaskPreset = {}) => { clearError(); setComposer({ project: project.id, origin, preset }); } };
  const Page = { home: HomePage, chat: ChatPage, inbox: InboxPage, work: WorkPage, knowledge: KnowledgePage, agents: AgentsPage, project: ProjectPage, accounts: AccountsPage }[route.view];
  const chat = route.view === 'chat';
  const locations = chatLocations(project, recentProject?.id === project.id ? lastChat : {});
  const chatHref = chat ? route.personalChat ? personalChatRoute(undefined, project.id) : routeFor(project.id, 'chat')
    : route.view === 'project' ? locations.team : locations.recent;
  const scopeTabs = <nav className="task-center-tabs" aria-label="会话范围">
    <a href={locations.personal} aria-current={route.personalChat ? 'page' : undefined}>个人会话</a>
    <a href={locations.team} aria-current={!route.personalChat ? 'page' : undefined}>项目会话</a>
  </nav>;
  const page = <PageRecovery section key={project.id + ':' + (route.personalChat ? 'personal' : route.view)}>
    <Suspense fallback={<Loading />}>{route.personalChat
    ? <PersonalChatPage workspace={workspace} project={project.id} conversation={route.item} />
    : <Page {...props} />}</Suspense>
  </PageRecovery>;
  return <Layout className="shell" hasSider={!narrow} data-collapsed={collapsed || undefined}>
    {!narrow && <WorkspaceSidebar collapsed={collapsed}><Navigation {...props} chatHref={chatHref} newProject={newProject} /></WorkspaceSidebar>}
    {narrow && <Drawer className="mobile-workspace-nav" placement="left" title="导航" size={280} open={drawer}
      onClose={() => setDrawer(false)} destroyOnHidden>
      <Navigation {...props} chatHref={chatHref} newProject={newProject} close={() => setDrawer(false)} />
    </Drawer>}
    <Layout className="workspace">
      <Layout.Header className="toolbar">
        <IconButton label={narrow ? '打开导航' : collapsed ? '展开侧栏' : '收起侧栏'} className="sidebar-toggle"
          onClick={() => {
            if (narrow) setDrawer(true);
            else { savePreference('contractor-sidebar-collapsed', String(!collapsed)); setCollapsed(!collapsed); }
          }}>{narrow ? <Menu /> : collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}</IconButton>
        {chat ? scopeTabs : <Breadcrumb aria-label="当前位置" className="toolbar-path" items={[
          { title: <a href={routeFor(project.id, 'project')}><FolderKanban size={14} /><span>{project.title}</span></a> },
          ...(route.view === 'project' ? [] : [{ title: titles[route.view] }]),
        ]} />}
        <WorkspaceSearch workspace={workspace} />
        {project.mayDispatch && !chat && route.view !== 'work' && (!narrow || route.view === 'project') &&
          <Button size="sm" type="button" aria-label="发起协作" className="create-button" onClick={() => props.openTask()}>
            <Plus />{!narrow && '发起协作'}
          </Button>}
      </Layout.Header>
      {reconnect}
      {offline && <div className="connection-banner" role="status">网络已断开，当前内容可能不是最新的。请联网后再提交。</div>}
      {error && !composing && <div className="toolbar-error"><Failure error={new Error(error)} dismiss={clearError} /></div>}
      <Layout.Content className={'main-view' + (chat ? ' task-center' : '')} id="main-content">
        {chat ? <div className="task-center-content">{page}</div> : page}
      </Layout.Content>
      {narrow && <nav className="mobile-dock" aria-label="移动工作台">
        <a href={routeFor(project.id, 'inbox')} aria-current={route.view === 'inbox' ? 'page' : undefined}>
          <Inbox />待办{workspace.actionCount > 0 && <b>{workspace.actionCount > 99 ? '99+' : workspace.actionCount}</b>}</a>
        <a href={chatHref} aria-current={chat ? 'page' : undefined}><MessageSquare />会话</a>
        <a href={routeFor(project.id, 'work')} aria-current={route.view === 'work' ? 'page' : undefined}><ListChecks />任务</a>
        <a href={settingsRoute('account', undefined, window.location.hash, project.id)}><UserRound />我的</a>
      </nav>}
    </Layout>
    {composing && <Composer {...props} preset={composing.preset} close={() => setComposer(null)} />}
    {projectModal}
  </Layout>;
}

function App() {
  const session = useData<Session>('session');
  const identity = session.data?.signedIn && session.data.actor
    ? JSON.stringify([session.data.org?.id, session.data.actor]) : undefined;
  return <MemberApp key={identity ?? 'signed-out'} identity={identity} session={session} />;
}

function MemberApp({ identity, session }: { identity?: string; session: ReturnType<typeof useData<Session>> }) {
  const client = useQueryClient();
  const storageKey = identity && 'contractor-drafts:' + identity;
  const busyRef = useRef(false);
  const dialogTrigger = useRef<HTMLElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [closingNotice, setClosingNotice] = useState(false);
  const [stored, setStored] = useState<Record<string, unknown>>(() => {
    try {
      const saved = JSON.parse(storageKey && sessionStorage.getItem(storageKey) || '{}') as unknown;
      return saved && typeof saved === 'object' ? saved as Record<string, unknown> : {};
    } catch { return {}; }
  });
  const [storageFailed, setStorageFailed] = useState(false);
  useEffect(() => {
    try {
      if (storageKey) sessionStorage.setItem(storageKey, JSON.stringify(stored));
      setStorageFailed(false);
    } catch { setStorageFailed(Object.keys(stored).length > 0); }
  }, [stored, storageKey]);
  const [scrollPositions] = useState(() => new Map<string, { top: number; left: number }>());
  useEffect(() => {
    const expired = (event: Event) => {
      const prior = client.getQueryData<Session>(['session']);
      client.clear();
      client.setQueryData<Session>(['session'], { ...prior, signedIn: false });
      if (event instanceof CustomEvent && event.detail?.signOut && storageKey)
        try { sessionStorage.removeItem(storageKey); } catch { /* 内存状态随账号卸载 */ }
      scrollPositions.clear();
      setNotice('');
    };
    window.addEventListener('contractor-session-expired', expired);
    return () => window.removeEventListener('contractor-session-expired', expired);
  }, [client, scrollPositions, storageKey]);
  useEffect(() => {
    setClosingNotice(false);
    if (!notice) return;
    const leave = window.setTimeout(() => setClosingNotice(true), 3360);
    const clear = window.setTimeout(() => setNotice(''), 3500);
    return () => { window.clearTimeout(leave); window.clearTimeout(clear); };
  }, [notice]);
  useEffect(() => {
    const remember = (event: PointerEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent && !['Enter', ' '].includes(event.key)) return;
      const target = event.target instanceof Element ? event.target : null;
      const trigger = target?.closest<HTMLElement>('button, a[href], [role="button"]');
      if (trigger && !trigger.closest('[role="dialog"]')) dialogTrigger.current = trigger;
    };
    document.addEventListener('pointerdown', remember, true);
    document.addEventListener('keydown', remember, true);
    return () => {
      document.removeEventListener('pointerdown', remember, true);
      document.removeEventListener('keydown', remember, true);
    };
  }, []);
  async function run<T>(task: () => Promise<T>, message?: string | ((result: T) => string)) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await task();
      await client.invalidateQueries();
      if (message) setNotice(typeof message === 'function' ? message(result) : message);
      return result;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '操作暂未完成，请重试。');
      // The server can invalidate an earlier decision or delivery while rejecting this action.
      if (failure instanceof ApiError && [403, 404, 409].includes(failure.status)) await client.invalidateQueries();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  return <ActionContext.Provider value={{ busy, run, error, clearError: () => setError(''), stored, scrollPositions, dialogTrigger,
    store: (key, value, expected) => setStored(previous => writeStoredValue(previous, key, value, expected)) }}>
    {session.error && !(session.data?.signedIn && mayKeepStale(session.error)) ? <div className="app-placeholder"><Failure error={session.error} retry={() => void session.refetch()} /></div>
      : session.isPending ? <Loading /> : session.data?.signedIn && activation
        ? <main className="login-wrap"><section className="login-sheet"><h1>当前已登录</h1>
          <p>请先退出当前账号，再重新打开邀请链接。</p>
          <Button onClick={() => location.reload()}>返回工作台</Button></section></main>
        : session.data?.signedIn ? <Workspace retrySession={session.error ? () => void session.refetch() : undefined} /> : <Login session={session.data} />}
    {storageFailed && <div className="draft-warning" role="status">草稿仅保留在当前页面，刷新前请复制未提交的内容。</div>}
    {notice && <div className="toast" role="status" data-closing={closingNotice}><CircleCheck size={17} />{notice}</div>}
  </ActionContext.Provider>;
}

const client = new QueryClient({ defaultOptions: { queries: { staleTime: 0, refetchOnWindowFocus: 'always' } } });
const styleNonce = document.querySelector<HTMLMetaElement>('meta[name="workbench-style-nonce"]')?.content;
// Keep the shell usable if a tab still references chunks from a previous build.
// An ordinary render error or a transient network failure must never cause a reload loop.
const unavailableModules = new WeakSet<object>();
window.addEventListener('vite:preloadError', event => {
  const cause = (event as Event & { payload?: unknown }).payload;
  if (cause && typeof cause === 'object') unavailableModules.add(cause);
});

function RecoverView({ asset }: { asset: boolean }) {
  const { busy } = useActions();
  const [checking, setChecking] = useState(asset);
  useEffect(() => {
    if (!checking) return;
    const url = location.href;
    const entry = document.querySelector('script[type="module"][src^="/assets/"]')?.getAttribute('src');
    const key = 'contractor:versionRefresh';
    const controller = new AbortController();
    const blocked = () => busy || !navigator.onLine || document.hidden || controller.signal.aborted
      || location.href !== url || !!document.querySelector('[role="dialog"], .draft-warning, .toast, input:focus, textarea:focus');
    const timer = window.setTimeout(() => controller.abort(), 3500);
    async function check() {
      try {
        if (!entry || blocked() || Date.now() - Number(sessionStorage.getItem(key)) < 60000) return;
        const response = await fetch('/', { cache: 'no-store', signal: controller.signal, redirect: 'error' });
        if (!response.ok) return;
        const index = await response.text();
        if (blocked() || !index.includes('name="workbench-style-nonce"') || index.includes(entry)
            || !index.includes('src="/assets/index-')) return;
        sessionStorage.setItem(key, String(Date.now()));
        location.reload();
      } catch { /* Keep navigation and explicit retry available. */ }
      finally { window.clearTimeout(timer); setChecking(false); }
    }
    void check();
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [checking, busy]);
  return <div className="page-scroll"><section className="app-placeholder view-recovery">
    <p role="alert">{checking ? '正在检查工作台版本…' : asset ? '页面资源未加载完整，联网后可以重新打开。' : '当前页面暂时无法显示。'}</p>
    <div className="actions">
      <Button disabled={busy || checking} onClick={() => location.reload()}>重新加载当前页</Button>
      {location.hash && location.hash !== '#/' && <a className="text-button" href="#/">返回工作台</a>}
    </div>
  </section></div>;
}

class PageRecovery extends Component<{ children: ReactNode; section?: boolean }, { failed: boolean; asset: boolean }> {
  state = { failed: false, asset: false };
  static getDerivedStateFromError(error: unknown) {
    return { failed: true, asset: !!error && typeof error === 'object' && unavailableModules.has(error) };
  }
  render() {
    if (this.state.failed && this.props.section) return <RecoverView asset={this.state.asset} />;
    if (this.state.failed) return <main className="app-placeholder">
      <p role="alert">当前页面未能打开。</p>
      <Button onClick={() => window.location.reload()}>重新加载当前页</Button>
    </main>;
    return this.props.children;
  }
}

function WorkbenchApp() {
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)');
  return <ConfigProvider locale={zhCN as unknown as ConfigProviderProps['locale']} wave={{ disabled: true }}
    button={{ autoInsertSpace: false }} csp={{ nonce: styleNonce }}
    theme={{ ...workbenchTheme, zeroRuntime: true }}>
    {/* Keep the provider mounted so a live OS setting change preserves the active editor. */}
    <MotionProvider motion={!reduced}><QueryClientProvider client={client}><PageRecovery><App /></PageRecovery></QueryClientProvider></MotionProvider>
  </ConfigProvider>;
}
createRoot(document.getElementById('app')!).render(<WorkbenchApp />);
