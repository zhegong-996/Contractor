import { TextArea } from './components/input.tsx';
import { ticketMilestones } from './ticket-timeline.ts';
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AtSign, ListChecks, Plus, Send } from 'lucide-react';
import { api, uid, useData, useMessages, type Agent, type ConversationMessage, type Ticket } from './api.ts';
import { Markdown } from './markdown.tsx';
import { Avatar, date, Ext, Failure, Field, Loading, short, Source, sourceName, useActions, useSessionScroll, useStored } from './ui.tsx';
import { Button } from './components/button.tsx';
import { routeFor, withConversationOrigin, type PageProps } from './navigation.ts';
import { selectedRosterIds } from './octop/TopicMemberPicker.tsx';
import { MentionChips, MentionPopover } from './octop/AgentMention.tsx';
import { ConsultationBrief } from './consultation-brief.tsx';
import { availableConsultants } from './consultation-summary.ts';
import { useExecutionTargets } from './execution-target.tsx';
import { consultationTarget } from './device-choice.ts';

type ConversationDraft = { text: string; nonce: string; consultants: string[]; devices?: { agent: string; device: string }[] };

type DiscussionMessage = Omit<ConversationMessage, 'channel' | 'sourceUrl' | 'assigned' | 'shareable'> & {
  shareable?: boolean; assigned?: ConversationMessage['assigned'];
  channel: string; sourceUrl?: string;
  questionTitle?: string; url?: string; linkLabel?: string; inline?: boolean; commit?: string; revisions?: Ticket['channelHistory'][number]['revisions'];
};

function ticketDiscussion(ticket: Ticket, messages: ConversationMessage[]): DiscussionMessage[] {
  const rows = new Map<string, DiscussionMessage>();
  rows.set(ticket.origin, { id: ticket.origin, actor: ticket.work.requester, text: ticket.request, at: ticket.createdAt,
    channel: ticket.work.source, consultations: undefined });
  for (const item of ticket.history) {
    if (!rows.has(item.id)) rows.set(item.id, { ...item, channel: 'web', consultations: undefined });
  }
  for (const item of messages) rows.set(item.id, { ...rows.get(item.id), ...item });
  for (const item of ticket.channelHistory) rows.set(item.id, {
    ...rows.get(item.id), id: item.id, actor: item.member, text: item.text, at: item.at, channel: item.source, url: item.url,
    linkLabel: item.linkLabel, revisions: item.revisions, inline: item.github?.kind === 'inline', commit: item.github?.commit, consultations: undefined,
  });
  return [...rows.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export function Conversation({ project, workspace, openTask, ticket, topic, route, desk = false }: PageProps & {
  ticket?: Ticket; topic?: string; desk?: boolean;
}) {
  const base = 'project/' + project.id + '/messages';
  const filter = ticket ? '?ticket=' + encodeURIComponent(ticket.id) : topic ? '?topic=' + encodeURIComponent(topic) : '';
  const reply = !ticket && (route.reply ?? route.message);
  const data = useMessages(base + filter + (reply ? (filter ? '&' : '?') + (route.reply ? 'reply=' : 'message=') + encodeURIComponent(reply) : ''));
  const activeTopic = ticket?.work.topic ?? topic;
  const [draft, saveDraft, finishDraft] = useStored<ConversationDraft>('conversation:' + base + filter, { text: '', nonce: uid(), consultants: [] });
  const setDraft = (next: ConversationDraft) => saveDraft({ ...next, nonce: uid() });
  const [sending, setSending] = useState<string>();
  const [source, setChannel, finishChannel] = useStored('conversation-source:' + base + filter + (reply ? ':' + reply : ''), '');
  const [agent, setAgent] = useState('');
  const input = useRef<HTMLDivElement>(null);
  const [mention, setMention] = useState<{ open: boolean; query: string; index: number }>({ open: false, query: '', index: 0 });
  const { run, busy, scrollPositions } = useActions();
  const agents: Agent[] = !project.mayDispatch ? [] : workspace.agents.filter(item => item.activeProjects.includes(project.id));
  const registered = project.topics.find(item => item.id === topic)?.consultants ?? [];
  const consultants = ticket ? [] : availableConsultants(workspace.agents, project, registered);
  const selected = selectedRosterIds(draft.consultants ?? [], consultants);
  const targets = useExecutionTargets(desk && !reply && project.mayStart && selected.length ? project.id : undefined);
  const mentions = selected.flatMap(id => consultants.filter(row => row.id === id)).map(participant => {
    const device = draft.devices?.find(row => row.agent === participant.id)?.device ?? '';
    return { participant, ...consultationTarget(targets, participant, device) };
  });
  const issue = mentions.find(item => item.unavailable || item.retry) ?? mentions.find(item => item.hint) ?? mentions.find(item => item.blocked);
  const needsDevice = !!issue;
  const waiting = mentions.some(row => row.waiting);
  const preferred = route.participant && consultants.some(item => item.id === route.participant) ? route.participant : undefined;
  useEffect(() => {
    if (preferred && !draft.consultants?.includes(preferred)) setDraft({ ...draft, consultants: [preferred] });
  }, [preferred]);
  const messages: DiscussionMessage[] | undefined = ticket ? ticketDiscussion(ticket, data.error ? [] : data.rows ?? [])
    : data.rows;
  const channels = [...new Set(messages?.map(item => item.channel) ?? [])];
  const filterable = desk || !!ticket;
  const channel = channels.includes(source) ? source : '';
  const answerRef = useRef<HTMLDetailsElement>(null);
  const originalReply = ticket && route.reply ? messages?.find(item => item.id === route.reply && item.questionTitle) : undefined;
  useLayoutEffect(() => {
    if (!originalReply || !answerRef.current) return;
    answerRef.current.open = true;
    answerRef.current.querySelector('summary')?.focus();
  }, [originalReply?.id]);
  const visible = messages?.filter(item => !filterable || !channel || item.channel === channel || item === originalReply);
  const entries = [
    ...(visible ?? []).map(message => ({ kind: 'message' as const, at: message.at, message })),
    ...(ticket && !channel ? ticketMilestones(ticket) : []).map(event => ({ kind: 'event' as const, at: event.at, event })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const [eventLimit, setEventLimit] = useStored('timeline-limit:' + (ticket?.id ?? ''), 30);
  const hidden = ticket && !originalReply ? Math.max(0, entries.length - eventLimit) : 0;
  const members = new Map(project.members.map(member => [member.name, member]));
  const scrollKey = JSON.stringify(['messages', base, filter, reply, channel]);
  const scroll = useSessionScroll(scrollKey, { ready: desk && !!data.data, preserveInitial: true });
  const tail = useRef({ key: '', follow: false });
  const last = visible?.at(-1);
  const lastChange = last?.id + ':' + (last?.consultations?.map(row => [row.status, row.recovery, row.revision].join(':')).join('|') ?? '');
  useLayoutEffect(() => {
    const pane = scroll.ref.current;
    if (!desk || !data.data || !pane) return;
    if (tail.current.key !== scrollKey) tail.current = { key: scrollKey, follow: !scrollPositions.has(scrollKey) };
    if (tail.current.follow) pane.scrollTop = pane.scrollHeight;
  }, [desk, !!data.data, scrollKey, lastChange, scrollPositions]);
  const messageLabel = '发送给项目成员';
  const messageInput = <TextArea rows={3} maxLength={3500} value={draft.text} required
    aria-label="留言" placeholder="输入留言…"
    onChange={event => setDraft({ ...draft, text: event.target.value })} />;
  const sourceFilter = filterable && channels.length > 1 && <select aria-label="筛选消息来源" value={channel}
    onChange={event => setChannel(event.target.value)}><option value="">全部来源</option>{channels.map(item =>
      <option value={item} key={item}>{sourceName(item)}</option>)}</select>;
  const pickMention = (picked: Agent) => {
    const next = selected.length < 4 && !selected.includes(picked.id) ? [...selected, picked.id] : selected;
    if (selected.length >= 4) return;
    const text = draft.text.replace(/(?:^|(?<=[\s，。！？、]))@[^\s@]*$/, '');
    input.current?.querySelector('textarea')?.focus();
    setDraft({ ...draft, text, consultants: next });
    setMention({ open: false, query: '', index: 0 });
  };
  const changeText = (text: string) => {
    setDraft({ ...draft, text });
    const match = text.match(/(?:^|[\s，。！？、])@([^\s@]*)$/);
    if (match) setMention(prev => prev.open && prev.query === match[1] ? prev : { open: true, query: match[1], index: 0 });
    else if (mention.open) setMention(prev => ({ ...prev, open: false }));
  };
  const mentionMatches = consultants.filter(agent => {
    const filter = mention.query.trim().toLowerCase();
    return !filter || agent.title.toLowerCase().includes(filter) || agent.owner.toLowerCase().includes(filter);
  }).slice(0, 8);
  const finishConverted = (request: string) => {
    if (draft.text.trim() === request) finishDraft({ text: '', nonce: uid(), consultants: [] });
  };
  const delegate = (message?: DiscussionMessage) => {
    if (busy || !project.mayDispatch || (message && !message.shareable)) return;
    const person = !message && mentions.length === 1 ? mentions[0] : undefined;
    const cited = message?.consultations?.flatMap(row => row.evidence?.map(ref => ref.id) ?? []) ?? [];
    openTask({ topic, parent: ticket?.id, agent: person?.participant.id, device: person?.selected || undefined,
      sourceMessage: message?.id, request: (message?.text ?? draft.text).trim() || undefined,
      onSubmitted: message ? undefined : finishConverted,
      material: cited.length ? [...new Set(cited)].slice(0, 8) : undefined });
  };
  const changedRoster = (draft.consultants?.length ?? 0) !== selected.length;
  const submit = async () => {
    const text = draft.text.trim();
    if (!text || busy || needsDevice || changedRoster) return;
    if (project.mayDispatch && !consultants.length && agent) {
      openTask({ topic, parent: ticket?.id, agent, request: text, onSubmitted: finishConverted });
      return;
    }
    const devices = mentions.flatMap(({ participant, selected: device }) => device ? [{ agent: participant.id, device }] : []);
    tail.current = { key: scrollKey, follow: true };
    setMention({ open: false, query: '', index: 0 });
    setSending('internal');
    const delivered = await run(() => selected.length
      ? api('project/' + project.id + '/consult', { text, nonce: draft.nonce, topic, agents: selected, ...(devices.length && { devices }) })
      : api(base, { text, nonce: draft.nonce, ticket: ticket?.id, topic }),
    selected.length ? '已发出只读咨询，回复将回到这里' : undefined);
    setSending(undefined);
    if (delivered) {
      finishDraft({ text: '', nonce: uid(), consultants: [] });
      finishChannel('');
      await data.refetch();
    }
  };
  return <section className={desk ? 'conversation-desk' : 'detail-stack'} aria-label={ticket ? '工单讨论' : undefined}>
    {ticket && <header className="ticket-discussion-heading"><h2>工单讨论</h2>{sourceFilter}</header>}
    {desk && sourceFilter && <div className="conversation-filter">{sourceFilter}</div>}
    <div className={desk ? 'conversation-scroll' : undefined} ref={desk ? scroll.ref : undefined} onScroll={desk ? event => {
      const panel = event.currentTarget;
      tail.current = { key: scrollKey, follow: panel.scrollHeight - panel.clientHeight - panel.scrollTop < 48 };
      scroll.onScroll(event);
    } : undefined}>
    {reply && <a className="text-button" href={routeFor(project.id, 'chat', topic, topic ? undefined : 'project')}>返回完整讨论</a>}
    {data.error && <Failure error={data.error} retry={() => void data.refetch()} />}
    {filterable && data.isPending && <Loading />}
    {data.hasNextPage && <Button size="sm" variant="ghost" disabled={data.isFetching} onClick={async () => {
      const pane = scroll.ref.current;
      const height = pane?.scrollHeight ?? 0, top = pane?.scrollTop ?? 0;
      tail.current = { key: scrollKey, follow: false };
      await data.fetchNextPage();
      if (pane) requestAnimationFrame(() => { pane.scrollTop = top + pane.scrollHeight - height; });
    }}>加载更早消息</Button>}
    {desk && visible?.length === 0 && <p className="conversation-empty">{channel ? '此来源暂无消息'
      : !project.mayStart ? '还没有讨论。你可以查看本项目的资料与进展。' : consultants.length ? '输入 @ 邀请 Agent 参与，回复会显示在这里。' : '还没有消息。在这里和项目成员讨论。'}</p>}
    {(!data.error || ticket) && entries.length > 0 && <div className="timeline" aria-label={ticket ? "工单时间线" : "成员讨论"}>
      {hidden > 0 && <Button size="sm" variant="ghost" onClick={() => setEventLimit(eventLimit + 30)}>显示较早动态（{hidden}）</Button>}
      {entries.slice(hidden).map(entry => {
        if (entry.kind === 'event') {
          const event = entry.event;
          return <article className="timeline-milestone" key={event.id}><time dateTime={event.at}>{date(event.at)}</time>
            <div>{event.href ? event.external ? <Ext href={event.href}>{event.title}</Ext> : <a href={event.href}>{event.title}</a> : <strong>{event.title}</strong>}
              {event.detail && <details><summary>详情</summary><p>{event.detail}</p></details>}</div></article>;
        }
        const item = entry.message;
        return <Fragment key={item.id}><article className="timeline-entry member-message">
        <Avatar avatar={members.get(item.actor)?.avatar} value={item.actor} /><div className="message">
          <div className="message-meta"><strong title={item.actor}>{members.get(item.actor)?.displayName ?? item.actor}</strong>{item.channel !== 'web' && <Source channel={item.channel} />}<time>{date(item.at)}</time>
            {item.shareable && project.mayDispatch && !item.assigned?.length && <button className="message-delegate" type="button"
              disabled={busy} onClick={() => delegate(item)}><ListChecks size={14} />以此委托</button>}
            {item.inline && <span>行内评论 {short(item.commit)}</span>}
            {(item.url || item.sourceUrl) && <Ext href={item.url ?? item.sourceUrl}>{item.linkLabel ?? '原消息'}</Ext>}
          </div>
          {item.questionTitle ? <details className="minor-disclosure" ref={item === originalReply ? answerRef : undefined}>
            <summary>{item.questionTitle} · 已处理 · 查看原答复</summary>
            <Markdown text={item.text} />
          </details> : <Markdown text={item.text} />}
          {!!item.assigned?.length && <div className="linked-work">{item.assigned.map(work =>
            <a key={work.id} href={withConversationOrigin(routeFor(project.id, 'work', work.id), route)}>
              <ListChecks size={15} aria-hidden /><strong title={work.title}>{work.title === item.text.trim().split(/\r?\n/)[0]?.slice(0, 100)
                ? (work.progress ? '联合工单' : '关联工单') + ' · 第 ' + work.version + ' 版' : work.title}</strong>
              <span>{work.accepted ? '已验收' : work.endReason ? work.endReason === 'stopped' ? '已停止' : '已结束'
                : work.progress ? '已齐 ' + work.progress.ready + ' / ' + work.progress.total
                : work.review ? '待验收' : work.stage === 'person' ? '等待处理' : work.stage === 'ended' ? '查看结果'
                  : work.stage === 'working' ? '执行中' : '查看工单'}</span>
              {work.progress && work.review && <small>主单待验收</small>}
              {work.progress?.next && <small>{work.progress.next.title} · {work.progress.next.state}
                {work.progress.next.owner && ' · ' + (members.get(work.progress.next.owner)?.displayName ?? work.progress.next.owner)}</small>}
              {work.progress?.deferred && <small>{work.progress.deferred.title} · {work.progress.deferred.state}</small>}
            </a>)}</div>}
          {item.revisions && item.revisions.length > 1 && <details className="minor-disclosure">
            <summary>消息修订 · {item.revisions.length}</summary>
            {item.revisions.map(revision => <div className="revision-note" key={revision.revision}><time>{date(revision.at)}</time><p>{revision.text || '原消息已撤回'}</p></div>)}
          </details>}
        </div>
      </article>{!!item.consultations?.length && <ConsultationBrief replies={item.consultations} route={route} />}</Fragment>; })}
    </div>}
    </div>
    {!reply && project.mayStart && <form className={desk ? 'form conversation-composer' : 'form ticket-composer'} onSubmit={event => {
      event.preventDefault();
      void submit();
    }}>
      {desk ? <><div className="mention-anchor" ref={input}>
        <TextArea rows={2} maxLength={3500} value={draft.text} required
          aria-label="项目会话输入" placeholder={selected.length ? '想请 Agent 分析什么？' : consultants.length ? '发消息，或 @ Agent 提问…' : '和项目成员讨论…'}
          onChange={event => changeText(event.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault(); void submit(); return;
            }
            if (!mention.open || !consultants.length) return;
            if (event.key === 'ArrowDown') { event.preventDefault(); setMention({ ...mention, index: (mention.index + 1) % Math.max(1, mentionMatches.length) }); }
            else if (event.key === 'ArrowUp') { event.preventDefault(); setMention({ ...mention, index: Math.max(0, mention.index - 1) }); }
            else if (event.key === 'Enter') {
              if (mentionMatches[mention.index]) { event.preventDefault(); pickMention(mentionMatches[mention.index]); }
            } else if (event.key === 'Escape') setMention({ ...mention, open: false });
          }}
          onBlur={() => setMention(prev => ({ ...prev, open: false }))} />
        {mention.open && !!consultants.length && <MentionPopover agents={consultants} query={mention.query} index={mention.index}
          disabled={selected.length >= 4} onPick={pickMention}
          onIndex={index => setMention({ ...mention, index })} />}
      </div>
      {!!selected.length && <MentionChips entries={mentions} onRemove={id => setDraft({ ...draft,
        consultants: draft.consultants.filter(row => row !== id), devices: draft.devices?.filter(row => row.agent !== id) })}
        onDevice={(id, device) => setDraft({ ...draft, devices: [
          ...(draft.devices ?? []).filter(row => row.agent !== id),
          ...(device ? [{ agent: id, device }] : []),
        ] })} />}
      </> : <Field label={ticket ? '留言' : messageLabel}>{messageInput}</Field>}
      {desk && issue?.hint && <div className="mention-hint" role="status">
        {issue.unavailable
          ? issue.participant.owner === workspace.actor
            ? <>请在<a href={'#/account?tab=workers&project=' + encodeURIComponent(project.id)}>我的 Worker</a>接入设备并授权本项目。</>
            : <><a href={routeFor(project.id, 'agents', issue.participant.id)}>{issue.participant.title}</a>暂无设备，请联系 {members.get(issue.participant.owner)?.displayName ?? issue.participant.owner}。</>
          : <>{issue.participant.title} · {issue.hint}</>}
        {issue.retry && <button className="text-button" type="button" onClick={() => {
          void targets.devices.refetch(); void targets.routes.refetch();
        }}>重新核对</button>}
      </div>}
      {desk && !issue && waiting && <div className="mention-hint" role="status">设备未就绪，提交后等待所选设备接单。</div>}
      <div className="form-actions">
        {desk && !!consultants.length && <Button size="sm" variant="ghost" type="button" aria-label="邀请 Agent 分析"
          aria-expanded={mention.open} disabled={selected.length >= 4} onMouseDown={e => e.preventDefault()}
          onClick={() => { input.current?.querySelector('textarea')?.focus(); setMention({ open: !mention.open, query: '', index: 0 }); }}>
          <AtSign /><span className="agent-action-name">问 Agent</span></Button>}
        {desk && project.mayDispatch && <Button className="compose-task" size="sm" variant="ghost" type="button"
          disabled={busy || changedRoster} aria-label={draft.text.trim() ? '带入当前内容新建工单' : '新建工单'} onClick={() => delegate()}>
          <Plus />{draft.text.trim() ? '转为委托' : '新建工单'}</Button>}
        {desk && !needsDevice && <span className="audience">{selected.length ? '只读分析 · 项目可见' : '项目可见'}</span>}
        {changedRoster && <span role="alert">所选 Agent 已变化。<button type="button" className="text-button"
          onClick={() => setDraft({ ...draft, consultants: [], devices: [] })}>清除选择</button></span>}
        {!desk && !consultants.length && !!agents.length && <select aria-label="委托 Agent" value={agent} onChange={event => {
          setAgent(event.target.value);
        }}>
          <option value="">仅发消息</option>
          {agents.map(item => <option key={item.id} value={item.id}>交给 {item.title}</option>)}
        </select>}
        <Button size="sm" type="submit" loading={sending === 'internal'} aria-label={desk && selected.length ? '咨询 ' + selected.length + ' 位' : undefined} disabled={busy || changedRoster || needsDevice || !draft.text.trim()}>{desk && <Send />}
          {desk ? selected.length ? <span><span className="mobile-analysis" aria-hidden="true">只读</span>{'咨询 ' + selected.length + ' 位'}</span> : '发送' : agent ? '确认委托' : ticket ? '仅在工单内留言' : '发送'}</Button>
      </div>
    </form>}
  </section>;
}
