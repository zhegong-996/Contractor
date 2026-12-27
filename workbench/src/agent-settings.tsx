import { useState } from 'react';
import { Bot, Laptop, Settings2 } from 'lucide-react';
import type { Collaboration } from '../../src/workbench/collaboration.ts';
import { api, mayKeepStale, useData, type Overview } from './api.ts';
import { Button } from './components/button.tsx';
import { Input, TextArea } from './components/input.tsx';
import { TabsContent } from './components/page-tabs.tsx';
import { LocalWorkerPair, RunnerConnectInstructions } from './execution-target.tsx';
import { ContextModules, HarnessCallDetails, HarnessPrompt, HarnessSave, HarnessSkills } from './harness-settings.tsx';
import { personalChatRoute } from './navigation.ts';
import { Avatar, date, Empty, Failure, Field, Loading, Modal, PageTabs, Pill, Section, short, useActions, useStored } from './ui.tsx';

type Assistant = ReturnType<Collaboration['platformAssistant']>;
type Agent = ReturnType<Collaboration['personalAgent']>;
type Workers = ReturnType<Collaboration['myWorkers']>;
type Model = NonNullable<Assistant['selection']>;
const modelKey = (model: Model | null) => model ? model.provider + '/' + model.model : '';
const modelLabel = (model: Model) => (model.provider === 'ollama' ? 'Ollama' : 'DeepSeek') + ' · ' + model.model;

function ModelPicker({ label, choices, selection, onChange }: {
  label: string; choices: Assistant['choices']; selection: Model | null; onChange: (value: Model | null) => void;
}) {
  const value = modelKey(selection);
  return <select aria-label={label} value={value} onChange={event => {
    const choice = choices.find(row => modelKey(row) === event.target.value);
    onChange(choice ? { provider: choice.provider, model: choice.model } : null);
  }}>
    <option value="">未启用</option>
    {selection && !choices.some(row => modelKey(row) === value) && <option value={value} disabled>{modelLabel(selection)}（已移除）</option>}
    {choices.map(row => <option key={modelKey(row)} value={modelKey(row)} disabled={!row.available}>
      {modelLabel(row)}{row.available ? '' : '（不可用）'}
    </option>)}
  </select>;
}

export function PlatformAssistantSettings() {
  const data = useData<Assistant>('admin/platform-assistant');
  if (data.error && (!data.data || !mayKeepStale(data.error))) return <Failure error={data.error} retry={() => void data.refetch()} />;
  if (!data.data) return <Loading />;
  return <>{data.error && <Failure error={data.error} retry={() => void data.refetch()} />}
    <RouterSettings current={data.data} /></>;
}

function RouterSettings({ current }: { current: Assistant }) {
  const [purpose, setPurpose] = useStored<'router' | 'memory'>('router-settings-purpose', 'router');
  const initial = { selection: current.selection, dailyLimit: String(current.dailyLimit), harness: current.harness, revision: current.revision };
  const [saved, remember] = useStored<typeof initial | undefined>('platform-assistant-draft', undefined);
  const plans = useData<ReturnType<Collaboration['routerPlans']>>('admin/platform-assistant/plans');
  type Plan = NonNullable<typeof plans.data>[number];
  const [plan, editPlan] = useState<{ original?: Plan; name: string; values: typeof initial }>();
  const [removing, setRemoving] = useState<Plan>();
  const [applying, setApplying] = useState<Plan>();
  const draft = plan?.values ?? saved ?? initial;
  const dirty = plan ? !plan.original || plan.name !== plan.original.name
    || JSON.stringify({ selection: draft.selection, dailyLimit: Number(draft.dailyLimit), harness: draft.harness }) !== JSON.stringify(plan.original.settings)
    : JSON.stringify(draft) !== JSON.stringify(initial);
  const conflict = plan ? !!plan.original && !!plans.data && !plans.data.some(row => row.id === plan.original!.id && row.revision === plan.original!.revision)
    : draft.revision !== current.revision;
  const { run, busy } = useActions();
  const setDraft = (values: typeof initial) => plan ? editPlan({ ...plan, values }) : remember(values);
  const openPlan = (row?: Plan) => editPlan(row ? { original: row, name: row.name,
    values: { ...row.settings, dailyLimit: String(row.settings.dailyLimit), revision: current.revision } } : undefined);
  const changeRole = (value: (typeof initial.harness)['router']) => setDraft({ ...draft, harness: { ...draft.harness, [purpose]: value } });
  const role = draft.harness[purpose];
  return <>
    <Section title="Router 方案" action={<Button size="sm" onClick={() => editPlan({ name: '', values: { ...draft } })}>新建方案</Button>}>
      {plans.error && <Failure error={plans.error} retry={() => void plans.refetch()} />}
      <Field label="正在编辑"><select aria-label="正在编辑" value={plan ? plan.original?.id ?? 'new' : 'active'}
        onChange={e => openPlan(plans.data?.find(row => row.id === e.target.value))}>
        <option value="active">平台生效配置</option>
        {plan && !plan.original && <option value="new">新方案草稿</option>}
        {plans.data?.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
      </select></Field>
      {plan && <Field label="方案名称"><Input aria-label="方案名称" required maxLength={80} form="router-settings" value={plan.name}
        onChange={e => editPlan({ ...plan, name: e.target.value })} /></Field>}
      {plan?.original && <div className="actions">
        <Button size="sm" variant="outline" disabled={busy || dirty || conflict} onClick={() => setApplying(plan.original)}>应用到平台</Button>
        <Button size="sm" variant="ghost" onClick={() => setRemoving(plan.original)}>删除方案</Button>
      </div>}
    </Section>
    <form id="router-settings" className="detail-stack harness-form" aria-label="平台 Router 配置" onSubmit={async event => {
      event.preventDefault();
      if (conflict || busy || !dirty) return;
      if (plan) {
        const settings = { selection: draft.selection, dailyLimit: Number(draft.dailyLimit), harness: draft.harness };
        const original = plan.original;
        const result = await run(() => api<{ id: string }>('admin/platform-assistant/plans', { name: plan.name.trim(), settings,
          ...(original ? { action: 'update', id: original.id, revision: original.revision } : { action: 'create' }) }), 'Router 方案已保存');
        if (result) { const fresh = await plans.refetch(); openPlan(fresh.data?.find(row => row.id === result.id)); }
        return;
      }
      if (await run(() => api('admin/platform-assistant', { ...draft, dailyLimit: Number(draft.dailyLimit) }), '平台 Router 配置已保存')) remember(undefined);
    }}>
      <Section title="模型与额度" action={<Pill tone={current.enabled ? 'green' : 'neutral'}>{current.enabled ? '已启用' : '未启用'}</Pill>}>
        <div className="form-grid">
          <Field label="共用模型"><ModelPicker label="共用模型" choices={current.choices} selection={draft.selection}
            onChange={selection => setDraft({ ...draft, selection })} /></Field>
          <Field label="每日调用上限"><Input aria-label="每日调用上限" type="number" min={1} max={1000} required
            value={draft.dailyLimit} onChange={e => setDraft({ ...draft, dailyLimit: e.target.value })} /></Field>
        </div>
        {!current.choices.length && <p className="muted-text">请先到<a href="#/platform?tab=models">模型服务</a>连接 DeepSeek，再选择共用模型。</p>}
      </Section>
      <PageTabs label="Router 能力配置" items={routerTabs} value={purpose} onChange={setPurpose}>
        {routerTabs.map(([key]) => <TabsContent key={key} value={key} className="detail-stack">
          {key === purpose && <>
            <HarnessPrompt value={role.instructions} limit={4000} contract={current.roles[purpose].contract}
              onChange={instructions => changeRole({ ...role, instructions })} />
            <HarnessSkills path="admin/platform-assistant/skills" scope="team" purpose={purpose} bindings={role.bindings}
              mounts={current.roles[purpose].mounts} onChange={bindings => changeRole({ ...role, bindings })} />
            {current.roles[purpose].modules.length > 0 && <Section title="上下文">
              <ContextModules modules={current.roles[purpose].modules} bindings={role.bindings}
                onChange={bindings => changeRole({ ...role, bindings })} />
            </Section>}
          </>}
        </TabsContent>)}
      </PageTabs>
      {plan ? <div className="actions">
        <Button type="submit" disabled={busy || conflict || !dirty || !plan.name.trim()}>保存方案</Button>
        <Button type="button" variant="ghost" onClick={() => openPlan(undefined)}>返回生效配置</Button>
        {conflict && <span role="alert">方案已更新，请重新选择。</span>}
      </div> : <HarnessSave conflict={conflict} dirty={dirty} busy={busy} savedAt={'配置版本 ' + short(current.revision, 8)}
        keep={() => setDraft({ ...draft, revision: current.revision })} refresh={() => remember(undefined)} />}
    </form>
    {removing && <Modal title="删除 Router 方案" close={() => setRemoving(undefined)}><p>删除「{removing.name}」的保存副本。平台继续使用当前生效配置。</p>
      <Button variant="destructive" disabled={busy} onClick={async () => {
        if (await run(() => api('admin/platform-assistant/plans', { action: 'remove', id: removing.id, revision: removing.revision }), '方案已删除')) {
          setRemoving(undefined); openPlan(undefined);
        }
      }}>确认删除方案</Button></Modal>}
    {applying && <Modal title="应用 Router 方案" close={() => setApplying(undefined)}><p>将「{applying.name}」的模型、额度、提示词和技能用于后续路由建议与知识提炼。</p>
      <Button disabled={busy} onClick={async () => {
        if (await run(() => api('admin/platform-assistant/plans/apply', { id: applying.id, revision: applying.revision,
          activeRevision: draft.revision }), '平台 Router 已应用方案')) { setApplying(undefined); openPlan(undefined); remember(undefined); }
      }}>确认应用</Button></Modal>}
    <Section title="最近调用" action={<span className="muted-text">今日 {Number(current.today?.calls ?? 0)} 次 · {Number(current.today?.tokens ?? 0).toLocaleString()} Token</span>}>
      {current.recent.length ? <div className="detail-stack">{current.recent.map((call, index) =>
        <div className="harness-call-row" key={call.id ?? call.opened + ':' + index}><div className="record-row">
          <strong>{call.purpose === 'router' ? '路由建议' : '知识提炼'}</strong>
          <span>{call.model}</span><span>{call.tokens === null ? '用量未知' : call.tokens.toLocaleString() + ' Token'}</span>
          <span className="muted-text">{date(new Date(call.opened).toISOString(), true)}</span>
          <Pill tone={call.state === 'completed' ? 'green' : 'neutral'}>{call.state === 'completed' ? '已完成' : call.state === 'failed'
            ? '失败' : call.state === 'unknown' ? '用量待核对' : '进行中'}</Pill>
        </div>{call.harness && <HarnessCallDetails stamp={call.harness} />}
      </div>)}</div> : <p className="muted-text">暂无调用</p>}
    </Section>
  </>;
}

const routerTabs = [['router', '路由建议'], ['memory', '知识提炼']] as const;

export function PersonalAgentSettings({ project, canConnect }: { project?: string; canConnect: boolean }) {
  const data = useData<Agent>('account/personal-agent');
  if (data.error && (!data.data || !mayKeepStale(data.error))) return <Failure error={data.error} retry={() => void data.refetch()} />;
  if (!data.data) return <Loading />;
  return <>{data.error && <Failure error={data.error} retry={() => void data.refetch()} />}
    <PersonalAgentForm current={data.data} project={project} canConnect={canConnect} /></>;
}

function PersonalAgentForm({ current, project, canConnect }: { current: Agent; project?: string; canConnect: boolean }) {
  const { title, description, instructions, experience, selection, harness, revision } = current;
  const initial = { title, description, instructions, experience, selection, harness, revision };
  const [saved, remember] = useStored<typeof initial | undefined>('personal-agent-draft', undefined);
  const draft = saved ?? initial;
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const conflict = draft.revision !== revision;
  const configurable = current.choices.some(model => model.available);
  const { run, busy } = useActions();
  return <form className="detail-stack harness-form" aria-label="个人 Agent 配置" onSubmit={async event => {
    event.preventDefault();
    if (conflict || busy || !dirty) return;
    if (await run(() => api('account/personal-agent', draft), '个人 Agent 配置已保存')) remember(undefined);
  }}>
    <header className="harness-identity">
      <Avatar value={current.title} kind="agent" size="large" />
      <div><h2>{current.title}</h2>
        {current.description && <p className="muted-text">{current.description}</p>}
        <Pill tone={current.enabled ? 'green' : current.selection ? 'amber' : 'neutral'}>
          {current.enabled ? '模型已配置' : current.selection ? '模型当前不可用' : '待配置模型'}
        </Pill>
      </div>
      {current.enabled && !dirty && <a className="text-button" href={personalChatRoute(undefined, project)}><Bot size={16} />打开我的会话</a>}
    </header>
    <Section title="基本信息">
      <div className="form-grid">
        <Field label="名称"><Input aria-label="名称" required maxLength={80} value={draft.title}
          onChange={e => remember({ ...draft, title: e.target.value })} /></Field>
        {(configurable || draft.selection) && <Field label="对话模型"><ModelPicker label="对话模型" choices={current.choices} selection={draft.selection}
          onChange={selection => remember({ ...draft, selection })} /></Field>}
      </div>
      {!configurable && <p className="info-callout">{canConnect ? <a href="#/platform?tab=models">先连接并许可团队模型</a>
        : '还没有可用的对话模型。请平台管理员检查模型连接和许可。'}</p>}
      {configurable && !draft.selection && <p className="muted-text">选择模型并保存后，就能在个人会话试聊。发送消息才会使用额度。</p>}
    </Section>
    <details className="form-disclosure agent-advanced">
      <summary>简介、提示词、技能与经验{draft.harness.skills.length > 0 && ' · 已选 ' + draft.harness.skills.length + ' 项技能'}</summary>
      <div className="detail-stack">
        <div className="harness-field"><Field label="简介"><Input aria-label="简介" maxLength={240} value={draft.description}
            onChange={e => remember({ ...draft, description: e.target.value })} /></Field></div>
        <HarnessPrompt value={draft.instructions} limit={2000} contract={current.contract}
          onChange={instructions => remember({ ...draft, instructions })} />
        <HarnessSkills path="account/personal-agent/skills" scope="personal" purpose="personal" bindings={draft.harness}
          mounts={current.mounts} onChange={harness => remember({ ...draft, harness })} />
        <Section title="经验与上下文">
          <ContextModules modules={current.modules} bindings={draft.harness} onChange={harness => remember({ ...draft, harness })} />
          <div className="harness-field"><Field label="经验内容"><TextArea aria-label="经验内容" rows={4} maxLength={4000}
            value={draft.experience} onChange={e => remember({ ...draft, experience: e.target.value })} /></Field></div>
        </Section>
      </div>
    </details>
    <HarnessSave conflict={conflict} dirty={dirty} busy={busy} savedAt={'配置版本 ' + short(current.revision, 8)}
      keep={() => remember({ ...draft, revision: current.revision })} refresh={() => remember(undefined)} />
  </form>;
}

const workerRecovery = {
  'codex-login': '到这台设备运行原来的连接命令，完成 Codex 登录。系统会沿用原配对。',
  'codex-sandbox': '到这台设备按执行端手册核对隔离工具。修复后用原命令连接。',
  'acp-unavailable': '到这台设备核对 ACP 版本、隔离工具和成员模型授权，然后使用原命令连接。',
};

export function MyWorkers({ workspace }: { workspace: Overview }) {
  const data = useData<Workers>('account/workers', 4000);
  const [edit, setEdit] = useState<Workers['devices'][number]>();
  const [pair, setPair] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const { run, busy } = useActions();
  if (data.error && (!mayKeepStale(data.error) || !data.data)) return <Failure error={data.error} retry={() => void data.refetch()} />;
  if (!data.data) return <Loading />;
  const { projects, devices, connectUrl } = data.data;
  const local = workspace.agents.some(agent => agent.owner === workspace.actor && agent.active && agent.executionCapabilities.local
    && projects.some(project => agent.activeProjects.includes(project.id)));
  return <>
    {data.error && <Failure error={new Error('暂时无法刷新设备，以下是上次状态。')} retry={() => void data.refetch()} />}
    <Section title="我的 Worker" action={!connectUrl && local && <Button size="sm" variant="outline" onClick={() => setPair(true)}>连接工作台主机</Button>}>
      {connectUrl ? <details className="minor-disclosure" open={!devices.length}>
        <summary>连接电脑或云服务器</summary>
        <RunnerConnectInstructions url={connectUrl} legacy={workspace.executionRuntime !== 'contractor'} />
      </details> : <p className="muted-text">团队尚未设置远程接入地址。</p>}
      {devices.length ? <div className="detail-stack">{devices.map(device =>
        <article className="worker-device" key={device.id}><div className="record-row">
          <Laptop size={18} aria-hidden="true" /><strong>{device.name}</strong>
          <Pill tone={device.state !== 'active' || !device.connected ? 'neutral' : device.diagnostic || device.claimsPaused ? 'amber' : 'green'}>
            {device.state === 'retired' ? '已退役' : device.state === 'lost' ? '已丢失' : device.state === 'suspended' ? '已暂停'
              : !device.connected ? '离线' : device.running ? '在线 · 执行中'
                : device.claimsPaused ? '已连接 · 暂不接单' : device.diagnostic ? '在线 · 部分引擎待就绪' : '在线 · 可接单'}</Pill>
          <span>{device.engines.map(engine => engine === 'codex' ? 'Codex' : 'Claude Code').join('、')
            || workspace.agents.find(agent => agent.id === device.agent)?.title || device.agent}</span>
          <span className="muted-text">{projects.filter(row => device.projects.includes(row.id)).map(row => row.title).join('、') || '尚未授权项目'}</span>
          {device.scopeEditable && device.state !== 'retired' && <Button size="sm" variant="outline" onClick={() => {
            setEdit(device); setSelected(device.projects);
          }}><Settings2 size={14} />项目授权</Button>}
          {device.state === 'active' || device.state === 'suspended' ? <Button size="sm" variant="ghost" disabled={busy}
            onClick={() => void run(() => api('device/' + device.id, { state: device.state === 'active' ? 'suspended' : 'active' }), '设备状态已更新')}>
            {device.state === 'active' ? '暂停接单' : '恢复接单'}</Button> : null}
        </div>
        {device.state === 'active' && (device.diagnostic || device.claimsPaused || !device.connected) && <div className="worker-recovery">
          {device.diagnostic ? <p>{workerRecovery[device.diagnostic]}</p>
            : !device.connected ? <p>{device.lastSeen ? <>上次连线 {date(new Date(device.lastSeen).toISOString(), true)}。 </> : null}
              在原设备运行原来的连接命令。已派到这台设备的工单会等待它上线。</p>
              : <p>设备已连上。请在设备终端核对接单提示。</p>}
          {device.diagnostic && device.diagnostic !== 'codex-login' && <a className="text-button"
            href="https://github.com/zhegong-996/Contractor/blob/main/docs/WORKBENCH-REMOTE-RUNNER.md" target="_blank" rel="noreferrer">执行端手册</a>}
        </div>}
        </article>)}</div> : <Empty title="暂无执行设备" icon={<Laptop />} />}
    </Section>
    {pair && <LocalWorkerPair workspace={workspace} close={() => setPair(false)} />}
    {edit && <Modal title={'接单范围 · ' + edit.name} close={() => setEdit(undefined)}>
      <form className="form" onSubmit={async event => {
        event.preventDefault();
        const done = await run(() => api('device/' + edit.id + '/projects', { revision: edit.revision, projects: selected }), '接单范围已保存');
        if (done) setEdit(undefined);
      }}>
        <fieldset className="admin-fieldset"><legend>允许接单的项目</legend>
          {edit.scopeProjects.length ? projects.filter(project => edit.scopeProjects.includes(project.id)).map(project => <label className="record-row" key={project.id}>
            <input type="checkbox" checked={selected.includes(project.id)} onChange={event => setSelected(event.target.checked
              ? [...selected, project.id] : selected.filter(id => id !== project.id))} />{project.title}
          </label>) : <p className="muted-text">暂无可授权的项目</p>}
        </fieldset>
        <p className="muted-text">取消某个项目后，设备将停止该项目上正在运行的任务。</p>
        <div className="form-actions"><Button type="submit" disabled={busy}>保存</Button></div>
      </form>
    </Modal>}
  </>;
}
