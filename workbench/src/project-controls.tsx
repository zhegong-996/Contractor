import { useState } from 'react';
import type { Collaboration } from '../../src/workbench/collaboration.ts';
import { api, part, useData } from './api.ts';
import { Button } from './components/button.tsx';
import { date, Failure, Loading, Modal, Pill, Section, useActions } from './ui.tsx';

type Rules = ReturnType<Collaboration['projectActions']>;
type Action = Rules['restricted'][number];
type Events = ReturnType<Collaboration['sourceLog']>;
const labels: Record<Action, string> = {
  dispatch: '工单 · 发起执行', priority: '工单 · 调整优先级', link: '交付 · 关联 PR 或分支', publish: '知识 · 采用候选',
};
const sources = { web: '工作台', feishu: '飞书', github: 'GitHub', figma: 'Figma', octop: '其他 IM', 'feishu-doc': '飞书文档' };
const outcomes = { received: '已收到', would_attach: '预计归入', would_review: '预计需确认', revoked: '已撤权', recheck: '需复核' };

function ActionEditor({ saved, route, refresh }: { saved: Rules; route: string; refresh: () => void }) {
  const [draft, set] = useState<Rules>();
  const { run, busy } = useActions();
  const value = draft ?? saved;
  const dirty = (Object.keys(labels) as Action[]).some(id => value.restricted.includes(id) !== saved.restricted.includes(id));
  const stale = dirty && value.revision !== saved.revision;
  return <Section title="项目操作权限">
    <p className="muted-text">勾选后，协作者可在已有授权范围内操作。维护人不受此开关影响，只读成员不能执行。</p>
    {(Object.keys(labels) as Action[]).map(id => <label className="record-row" style={{ justifyContent: 'space-between' }} key={id}>
      <strong>{labels[id]}</strong>
      <span className="check-row"><input type="checkbox" checked={!value.restricted.includes(id)} disabled={busy || stale}
        onChange={e => set({ ...value, restricted: e.target.checked ? value.restricted.filter(x => x !== id) : [...value.restricted, id] })} />协作者</span>
    </label>)}
    {stale && <p role="alert">其他维护人已更新权限，请读取最新设置后重新选择。</p>}
    {dirty && <div className="actions">
      <Button size="sm" variant="outline" disabled={busy} onClick={() => set(undefined)}>{stale ? '读取最新设置' : '取消'}</Button>
      <Button size="sm" disabled={busy || stale} onClick={async () => {
        if (await run(() => api(route, value), '项目操作权限已更新')) set(undefined);
        refresh();
      }}>保存操作权限</Button>
    </div>}
  </Section>;
}

function SourceLog({ root }: { root: string }) {
  const [open, toggle] = useState(false);
  const { run, busy } = useActions();
  const [edit, setEdit] = useState<{ source: Events['observe'][number]; observe: boolean; revision: number }>();
  const [pages, go] = useState<number[]>([]);
  const before = pages.at(-1);
  const query = useData<Events>(open ? root + 'source-events' + (before ? '?before=' + before : '') : '');
  const data = query.data;
  return <details className="form-disclosure" onToggle={e => toggle(e.currentTarget.open)}>
    <summary>来源归属与版本记录</summary>
    {open && (query.error ? <Failure error={query.error} retry={() => void query.refetch()} /> : !data ? <Loading /> : <>
      <p className="muted-text">只观察时记录预计归属，不自动派工或导入。撤权始终生效。启用处理仍需先连接来源。</p>
      {(['feishu', 'github', 'octop', 'figma', 'feishu-doc'] as const).map(source => {
        const observe = data.observe.includes(source);
        return <div className="record-row" style={{ justifyContent: 'space-between' }} key={source}>
          <strong>{sources[source]}</strong>
          <div className="actions"><Pill tone={observe ? 'amber' : undefined}>{observe ? '只观察' : '按规则处理'}</Pill>
            {data.managed.includes(source) ? <small>部署锁定</small> : <Button size="sm" variant="outline"
              aria-label={sources[source] + (observe ? ' · 恢复处理' : ' · 只观察')}
              onClick={() => setEdit({ source, observe: !observe, revision: data.revision })}>{observe ? '恢复处理' : '只观察'}</Button>}
          </div>
        </div>;
      })}
      {edit && <Modal title={sources[edit.source] + (edit.observe ? ' · 只观察' : ' · 恢复处理')} close={() => setEdit(undefined)}>
        <p>{edit.observe ? '新消息和修订只记录归属。已派发的任务继续执行。' : '新消息将按项目规则处理，观察期的同一条命令不会补派。资料同步会重新核对当前版本。'}</p>
        <div className="form-actions">
          <Button variant="outline" onClick={() => setEdit(undefined)}>取消</Button>
          <Button disabled={busy} onClick={async () => {
            if (await run(() => api(root + 'source-mode', edit), '来源处理方式已更新')) setEdit(undefined);
            await query.refetch();
          }}>{edit.observe ? '确认只观察' : '确认恢复'}</Button>
        </div>
      </Modal>}
      {data.entries.map(row => <div className="record-row" key={row.seq} style={{ overflowWrap: 'anywhere' }}>
        <div><strong>{sources[row.source]}</strong> · {date(row.at)} {row.topic && ' · ' + row.topic}
          {row.revision && <small> · 修订 {row.revision}</small>}
          {row.evidence?.map((item, i) => <p className="muted-text" key={i}>{item.repository} {item.branch} · {
            item.basis === 'comment' ? '评论对应提交' : item.basis === 'pull' ? 'PR 采集时提交' : item.basis === 'observed' ? '入站后查询' : '当时版本未知'
          } {item.sha && <code title={item.sha}>{item.sha.slice(0, 10)}</code>}</p>)}</div>
        <Pill tone={['revoked', 'would_review'].includes(row.decision) ? 'amber' : undefined}>{outcomes[row.decision]}</Pill>
      </div>)}
      {!data.entries.length && <p className="muted-text">暂无来源记录</p>}
      <div className="actions">
        {!!before && <Button variant="outline" size="sm" onClick={() => go(pages.slice(0, -1))}>上一页</Button>}
        {!before && <Button variant="outline" size="sm" disabled={query.isFetching} onClick={() => void query.refetch()}>刷新</Button>}
        {data.entries.length === 50 && <Button size="sm" onClick={() => go([...pages, data.entries.at(-1)!.seq])}>更早记录</Button>}
      </div>
    </>)}
  </details>;
}

export function ProjectControls({ project }: { project: string }) {
  const root = 'project/' + part(project) + '/';
  const route = root + 'actions';
  const rules = useData<Rules>(route);
  return <>
    {rules.error ? <Failure error={rules.error} retry={() => void rules.refetch()} /> : !rules.data ? <Loading /> :
      <ActionEditor saved={rules.data} route={route} refresh={() => void rules.refetch()} />}
    <SourceLog root={root} />
  </>;
}
