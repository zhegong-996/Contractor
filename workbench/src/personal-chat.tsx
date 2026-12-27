import { useLayoutEffect, useRef, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ArrowLeft, Bot, MessageSquare, Plus, Send, Settings2 } from 'lucide-react';
import type { Collaboration } from '../../src/workbench/collaboration.ts';
import { api, part, uid, useData, type Overview } from './api.ts';
import { Button } from './components/button.tsx';
import { TextArea } from './components/input.tsx';
import { HarnessCallDetails } from './harness-settings.tsx';
import { Markdown } from './markdown.tsx';
import { personalChatRoute, routeFor, settingsRoute } from './navigation.ts';
import { Avatar, date, Empty, Failure, Loading, useActions, useSessionScroll, useStored } from './ui.tsx';

type Directory = ReturnType<Collaboration['personalConversations']>;
type History = ReturnType<Collaboration['personalConversation']>;
type Profile = ReturnType<Collaboration['personalAgent']>;

function useChatPages<T extends { next?: number }>(url: string, interval: number) {
  return useInfiniteQuery({
    queryKey: [url], enabled: !!url, initialPageParam: undefined as number | undefined,
    queryFn: ({ signal, pageParam }) => api<T>(url + (pageParam ? '?before=' + pageParam : ''), undefined, signal),
    getNextPageParam: page => page.next, refetchInterval: interval, retry: false,
  });
}

export function PersonalChatPage({ workspace, project, conversation }: { workspace: Overview; project?: string; conversation?: string }) {
  const directory = useChatPages<Directory>('personal-chat', 8000);
  const entries = [...new Map(directory.data?.pages.flatMap(page => page.rows.map(row => [row.id, row] as const))).values()];
  const profile = useData<Profile>('account/personal-agent', 4500);
  const configure = settingsRoute('account', 'agent', personalChatRoute(conversation, project), project);
  const [newChat, start] = useState(false);
  const firstChat = !!directory.data && !directory.error && !entries.length && !conversation;
  const showComposer = firstChat || !!conversation || newChat;
  const listScroll = useSessionScroll('my-conversations', { ready: !directory.isPending, visibleAt: conversation ?? String(newChat) });
  return <div className="split chat-split personal-chat" data-has-detail={showComposer}>
    {!firstChat && <aside className="split-list conversation-directory" aria-label="个人会话历史">
      <div className="list-header"><div className="list-title"><h2>个人会话</h2>
        <Button size="sm" variant="outline" onClick={() => { start(true); window.location.hash = personalChatRoute(undefined, project); }}>
          <Plus />新会话
        </Button>
      </div></div>
      <div className="list-scroll" {...listScroll}>
        {directory.error ? <Failure error={directory.error} retry={() => void directory.refetch()} /> : directory.isPending ? <Loading />
          : entries.length ? entries.map(row => <a className="list-item" href={personalChatRoute(row.id, project)} key={row.id}
            aria-current={conversation === row.id ? 'page' : undefined} onClick={() => start(false)}>
            <div className="list-item-top"><MessageSquare size={16} /><strong>{row.title}</strong></div>
            <div className="list-item-meta"><time>{date(row.updatedAt)}</time></div></a>)
            : <Empty title="还没有个人会话" icon={<MessageSquare />} />}
        {directory.hasNextPage && <Button size="sm" variant="outline" disabled={directory.isFetching}
          onClick={() => void directory.fetchNextPage()}>加载更早会话</Button>}
      </div>
    </aside>}
    <div className="split-detail chat-detail">
      <header className="chat-heading">
        <div className="chat-heading-title">
          {!firstChat && <a className="chat-back" href={personalChatRoute(undefined, project)} onClick={() => start(false)} aria-label="返回个人会话列表"><ArrowLeft size={17} /></a>}
          <Avatar kind="agent" value={profile.data?.title ?? '个人 Agent'} />
          <div><h1>{profile.data?.title ?? '个人 Agent'}</h1>
            <div className="inline-meta">{profile.data?.selection?.model && <span>{profile.data.selection.model}</span>}<span>仅本人可见</span></div>
          </div>
        </div>
        {(conversation || profile.data?.enabled) && <a className="text-button" href={configure}><Settings2 size={16} />配置 Agent</a>}
      </header>
      {profile.error && <Failure error={profile.error} retry={() => void profile.refetch()} />}
      <PersonalChatThread key={conversation ?? 'new'} {...{ workspace, project, conversation, configure }} profile={profile.data} loadingProfile={profile.isPending}
        openNew={() => start(true)} />
    </div>
  </div>;
}

function PersonalChatThread({ workspace, project, conversation, profile, loadingProfile, configure, openNew }: {
  workspace: Overview; project?: string; conversation?: string; profile?: Profile; loadingProfile: boolean; configure: string; openNew: () => void;
}) {
  const data = useChatPages<History>(conversation ? 'personal-chat/' + part(conversation) : '', 2000);
  const [initial] = useState(() => ({ text: '', nonce: uid() }));
  const [draft, setDraft, finishDraft] = useStored('personal-chat-draft:' + workspace.actor + ':' + (conversation ?? 'new'), initial);
  const { busy, run } = useActions();
  const [sending, setSending] = useState(false);
  const { scrollPositions } = useActions();
  const scrollKey = 'my-thread:' + (conversation ?? 'new');
  const savedScroll = useSessionScroll(scrollKey, { ready: !conversation || !!data.data, preserveInitial: true });
  const scroll = savedScroll.ref;
  const stick = useRef(!scrollPositions.has(scrollKey));
  const rounds = data.error ? [] : [...new Map(data.data?.pages.slice().reverse().flatMap(page => page.rows.map(row => [row.id, row] as const))).values()];
  const last = rounds.at(-1);
  const waiting = last?.state === 'pending';
  const usesHistory = profile?.modules.find(module => module.id === 'conversation-history')?.enabled;
  useLayoutEffect(() => {
    if (stick.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [last?.id, last?.state]);
  const author = workspace.actorProfile?.displayName ?? workspace.actor;
  const available = profile?.choices.some(model => model.available);
  const connect = available ? configure
    : workspace.canManageServices ? settingsRoute('platform', 'models', personalChatRoute(conversation, project), project) : undefined;
  const team = workspace.projects.find(p => p.id === project) ?? workspace.projects[0];
  return <div className="conversation-desk personal-chat-thread">
    <div className="conversation-scroll" ref={scroll} onScroll={event => {
      savedScroll.onScroll(event);
      const panel = event.currentTarget;
      stick.current = panel.scrollHeight - panel.clientHeight - panel.scrollTop < 64;
    }}>
      {conversation && data.error ? <Failure error={data.error} retry={() => void data.refetch()} />
        : conversation && data.isPending || !conversation && loadingProfile ? <Loading />
        : !rounds.length && profile && (profile.enabled
          ? <Empty title="今天想一起解决什么？" icon={<Bot />}
              description="可以先梳理问题、比较方案，决定后再去项目讨论。" />
          : <Empty title={available ? '给个人 Agent 选一个模型' : '暂时没有可用模型'} icon={<Bot />}
              description={available ? '保存后，就能在这里进行私人对话。'
                : connect ? '在模型服务中连接并许可模型，然后为个人 Agent 选用。'
                : '请联系平台管理员，为团队开通可用模型。'}
              action={connect ? <a className="text-button" href={connect}>{available ? '选择模型' : '打开模型服务'}</a>
                : team ? <a className="text-button" href={routeFor(team.id, 'chat', undefined, 'project')}>去项目讨论</a> : undefined} />)}
      <div className="timeline" aria-label="聊天记录">
        {data.hasNextPage && <Button size="sm" variant="ghost" className="self-start" disabled={data.isFetchingNextPage}
          onClick={async () => {
            const height = scroll.current?.scrollHeight ?? 0;
            const top = scroll.current?.scrollTop ?? 0;
            stick.current = false;
            await data.fetchNextPage();
            requestAnimationFrame(() => { if (scroll.current) scroll.current.scrollTop = top + scroll.current.scrollHeight - height; });
          }}>加载更早消息</Button>}
        {rounds.map(turn => {
          const agentTitle = turn.harness?.title ?? profile?.title ?? '个人 Agent';
          return <div className="personal-chat-turn" key={turn.id}>
          <article className="timeline-entry member-message"><Avatar avatar={workspace.actorProfile?.avatar} value={author} />
            <div className="message"><div className="message-meta"><strong>{author}</strong><time>{date(turn.openedAt)}</time></div>
              <Markdown text={turn.question} /></div></article>
          <article className="timeline-entry"><Avatar kind="agent" value={agentTitle} />
            <div className="message"><div className="message-meta"><strong>{agentTitle}</strong>
              {turn.model && <span>{turn.model}</span>}{turn.answeredAt && <time>{date(turn.answeredAt)}</time>}</div>
              {turn.state === 'answered' && turn.answer ? <Markdown text={turn.answer} /> : turn.state === 'pending'
                ? <p className="agent-typing" role="status"><span className="typing-dots"><i /><i /><i /></span>正在回复</p> : <div className="actions">
                  <p className="muted-text">{turn.error ?? '暂未收到回复'}</p>
                  {turn.id === last?.id && !draft.text.trim() && <Button size="sm" variant="outline" onClick={() => setDraft({ text: turn.question, nonce: uid() })}>再问一次</Button>}
                </div>}
              {turn.harness && <HarnessCallDetails stamp={turn.harness} />}
            </div></article>
          </div>;
        })}
      </div>
    </div>
    {rounds.length > 0 && profile && !profile.enabled && <div className="info-callout" role="status">当前模型不可用，历史消息仍可查看。
      {connect ? <a href={connect}>{available ? '换一个模型' : '打开模型服务'}</a> : '请联系平台管理员。'}</div>}
    {(profile?.enabled || !!draft.text) && (!conversation || !!data.data && !data.error) && <form className="form conversation-composer" onSubmit={async event => {
      event.preventDefault();
      if (!draft.text.trim() || !profile?.enabled || waiting || busy) return;
      stick.current = true;
      const origin = window.location.hash;
      setSending(true);
      const next = await run(() => api<ReturnType<Collaboration['sendPersonalMessage']>>('personal-chat', {
        conversation, nonce: draft.nonce, question: draft.text.trim(),
      }));
      setSending(false);
      if (next) {
        finishDraft({ text: '', nonce: uid() });
        if (origin !== window.location.hash) return;
        openNew();
        if (next.conversation !== conversation) window.location.hash = personalChatRoute(next.conversation, project);
      }
    }}>
      <TextArea aria-label="发给我的 Agent" placeholder={profile?.enabled ? '给个人 Agent 发消息…' : '连接模型后即可提问'} rows={2}
        onKeyDown={event => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
            event.preventDefault(); event.currentTarget.form?.requestSubmit();
          }
        }} value={draft.text} maxLength={3000}
        readOnly={!profile?.enabled || sending && !conversation} onChange={event => setDraft({ text: event.target.value, nonce: uid() })} />
      <div className="form-actions"><span className="personal-context-note">{usesHistory ? '仅自己可见 · 参考最近 8 轮' : '仅自己可见 · 不引用历史'}</span>
        <Button size="sm" type="submit" loading={sending} disabled={busy || waiting || !profile?.enabled || !draft.text.trim()}><Send />发送</Button></div>
    </form>}
  </div>;
}
