import { useState } from 'react';
import { api, useData, type Project, type TopicContacts } from './api.ts';
import { Button } from './components/button.tsx';
import { Failure, Loading, Modal, useActions } from './ui.tsx';

export function TopicContactSettings({ project, topic, close }: { project: Project; topic: string; close: () => void }) {
  const route = 'project/' + project.id + '/topic-contacts/' + topic;
  const data = useData<TopicContacts>(route);
  const [chosen, setChosen] = useState<string[]>();
  const available = data.data?.chosen.filter(id => data.data?.agents.some(agent => agent.id === id)) ?? [];
  const selection = chosen ?? available;
  const { run, busy } = useActions();
  return <Modal title="配置主题的只读 Agent" close={close}>
    {data.error ? <Failure error={data.error} retry={() => void data.refetch()} /> : !data.data ? <Loading /> : data.data.provisioned
      ? <p className="muted-text">此主题的 Agent 和资料范围由部署者配置。</p>
      : <form className="form" onSubmit={async event => {
        event.preventDefault();
        if (await run(() => api(route, { agents: selection }), '只读 Agent 已保存')) close();
      }}><fieldset className="selection"><legend>选择项目内的 Agent（已选 {selection.length}/4）</legend>
        {data.data.chosen.length !== available.length && <p className="muted-text">部分 Agent 已不可用，保存时将移除。</p>}
        {data.data.agents.map(agent => <label key={agent.id} className="check-row">
          <input type="checkbox" name="agent" value={agent.id} checked={selection.includes(agent.id)}
            disabled={busy || (selection.length >= 4 && !selection.includes(agent.id))}
            onChange={e => setChosen(e.target.checked ? [...selection, agent.id] : selection.filter(id => id !== agent.id))} />
          <span>{agent.title} · {agent.owner}</span>
        </label>)}
        {!data.data.agents.length && <p className="muted-text">请先让 Agent 所有者把 Agent 加入项目。</p>}
      </fieldset><div className="form-actions"><Button type="submit" disabled={busy}>保存</Button></div></form>}
  </Modal>;
}
