import { ArrowLeft, BookOpen, Bot, ChevronRight, ListChecks, MessageSquare, PanelRight, Plus, Radio } from 'lucide-react';
import { part, useData, useTickets, type TopicRule } from './api.ts';
import { Conversation } from './conversation.tsx';
import { availableConsultants } from './consultation-summary.ts';
import { ConversationDirectory } from './conversation-directory.tsx';
import { decisionRoute, projectWorkRoute, routeFor, withConversationOrigin, type PageProps } from './navigation.ts';
import { Button } from './components/button.tsx';
import { Avatar, Empty, Ext, Failure, Pill, short, Source, TicketStatus, useStored } from './ui.tsx';

export function ChatPage(props: PageProps) {
  const { project, workspace, route } = props;
  const hasDetail = !!route.item || route.tab === 'project';
  const selected = project.topics.find(topic => topic.id === route.item);
  const people = availableConsultants(workspace.agents, project, selected?.consultants);
  const [showDetails, setDetails] = useStored('chat-context:' + project.id, window.matchMedia('(min-width: 1500px)').matches);
  const tasks = useTickets({ project: project.id, topic: selected?.id, purpose: 'work', limit: 8 }, hasDetail && showDetails, 5000).rows;
  const rules = useData<TopicRule[]>(selected ? 'project/' + part(project.id) + '/topic-rules/' + part(selected.id) : '', 8000);
  const first = workspace.needsYou.find(item => item.actionable && item.project === project.id);
  const rule = rules.data?.[0];
  const github = project.resources.some(resource => resource.source === 'github' && resource.state === 'bound' && resource.purpose !== 'reference');
  return <div className="split chat-split" data-has-detail={hasDetail}>
    <ConversationDirectory {...props} />
    <div className="split-detail chat-detail">{!hasDetail ? <Empty title="选择一个会话" icon={<MessageSquare />} /> : <>
      <header className="chat-heading">
        <div className="chat-heading-title">
          <a className="chat-back" href={routeFor(project.id, 'chat')} aria-label="返回会话列表" title="返回会话列表"><ArrowLeft size={17} /></a>
          <div className="chat-heading-icon" aria-hidden="true"><MessageSquare size={18} /></div>
          <div className="room-title"><h1>{selected?.title ?? '项目讨论'}</h1>
            <span>{project.title}<span className="room-population"> · {project.members.length} 位成员{people.length > 0 && ' · 可咨询 ' + people.length + ' 位 Agent'}</span></span></div>
        </div>
        <div className="actions">
          <a className="chat-work-link" href={projectWorkRoute(project.id, selected?.id)} aria-label={selected ? '查看主题工单' : '查看项目工单'}><ListChecks size={17} /><span>工单</span></a>
          <Button size="sm" variant="ghost" className="context-toggle" aria-expanded={showDetails} aria-controls="chat-context"
            aria-label={showDetails ? '收起上下文' : '查看上下文'} title={showDetails ? '收起上下文' : '查看上下文'}
            onClick={() => setDetails(!showDetails)}><PanelRight /><span>上下文</span></Button>
        </div>
      </header>
      {route.welcome && (!route.item || selected) && <aside className="welcome-brief" aria-label="加入项目">
        <div><strong>你已加入{project.title}</strong><span>{project.mayStart ? '协作成员' : '只读成员'}</span>
          <button type="button" aria-label="收起入门提示" onClick={() => window.location.replace(
            routeFor(project.id, 'chat', selected?.id, selected ? undefined : 'project'))}>知道了</button></div>
        {first ? <a href={decisionRoute(first, project.id) ?? routeFor(project.id, 'inbox') + '?decision=' + first.id}>
          待你处理 · {first.ticketTitle ?? first.title}</a>
          : rule ? <a href={routeFor(project.id, 'knowledge', rule.id, 'current')}>已采用的依据 · {rule.title}</a>
          : <a href={projectWorkRoute(project.id, selected?.id)}>查看{selected ? '主题' : '项目'}进展</a>}
      </aside>}
      {route.item && !selected ? <Empty title="这个主题当前不可见" /> : <div className="chat-content" data-context={showDetails || undefined}>
        <Conversation key={selected?.id ?? 'project'} {...props} topic={selected?.id} desk />
        {showDetails && <aside id="chat-context" className="chat-context" aria-label="讨论上下文">
          <section><h2><Radio size={16} />项目资料</h2>
            {github && <div className="record-row"><Source channel="github" /><a href={routeFor(project.id, 'project', undefined, 'sources')}>仓库连接</a></div>}
            <a className="text-button" href={routeFor(project.id, 'project', undefined, 'sources')}>资料与连接 <ChevronRight size={15} /></a>
          </section>
          {project.mayDispatch && <section><h2><Bot size={16} />可咨询 Agent</h2>
            {people.length ? people.map(agent => <a className="chat-context-link" key={agent.id}
              href={routeFor(project.id, 'agents', agent.id)}><Avatar kind="agent" value={agent.title} /><span>{agent.title}</span></a>)
              : <p className="muted-text">{selected ? '此主题暂无已授权的咨询 Agent' : '选择主题查看可咨询的 Agent'}</p>}
          </section>}
          <section><h2><ListChecks size={16} />{selected ? '交付工单' : '近期交付工单'}</h2>
            {tasks.slice(0, 8).map(item => <a className="chat-context-link" key={item.id}
              href={withConversationOrigin(routeFor(project.id, 'work', item.id), route)}>
              <span><code title={item.id}>{short(item.id)}</code> {item.title}</span><TicketStatus ticket={item} />
            </a>)}
            {!tasks.length && <p className="muted-text">暂无交付工单</p>}
          </section>
          {rules.data && rules.data.length > 0 && <section><h2><BookOpen size={16} />已采用的验收知识</h2>
            {rules.data.map(rule => <a className="chat-context-link" href={routeFor(project.id, 'knowledge', rule.id, 'current')} key={rule.id}>{rule.title}</a>)}
          </section>}
          <a className="text-button" href={routeFor(project.id, 'knowledge', undefined, 'activity')}><BookOpen size={16} />项目知识</a>
        </aside>}
      </div>}
    </>}</div>
  </div>;
}
