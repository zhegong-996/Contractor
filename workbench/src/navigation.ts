import { useSyncExternalStore } from 'react';
import type { Decision, Overview, Project } from './api.ts';

export const titles = { home: '工作台', chat: '会话', inbox: '待我处理', work: '任务中心', knowledge: '知识与记忆', agents: 'Agent', project: '项目', accounts: '连接与账号' } as const;
export type View = keyof typeof titles;
export type GlobalView = 'platform' | 'account';
type ConversationOrigin = { project: string; item?: string; tab?: string; message?: string; reply?: string };
export type Route = { project: string; view: View; item?: string; tab?: string; run?: number; attempt?: number; revision?: string;
  verificationCase?: string; message?: string; reply?: string; participant?: string; global?: GlobalView; conversationOrigin?: ConversationOrigin;
  inboxScope?: 'all' | 'project'; welcome?: boolean; personalChat?: true; workTopic?: string; projectWork?: boolean; myWork?: boolean; inboxOrigin?: string; decision?: string; reviewRevision?: string; returnTo?: string;
  consultation?: { ticket: string; revision: string } };
export type TaskPreset = {
  request?: string; sourceMessage?: string;
  onSubmitted?: (request: string) => void;
  agent?: string; device?: string; parent?: string; topic?: string; material?: string[];
  personal?: boolean;
  lesson?: { id: string; title: string; ticket: string; metric: string; unit: string; baseline: number };
};
export type PageProps = {
  workspace: Overview; project: Project; route: Route;
  inboxSync?: { at: number; delayed: boolean };
  openTask: (preset?: TaskPreset) => void;
};
export function routeFor(project: string, view: View, item?: string, tab?: string): string {
  return '#/' + [project, view, ...(item ? [item] : [])].map(encodeURIComponent).join('/') +
    (tab ? '?tab=' + encodeURIComponent(tab) : '');
}
export function go(project: string, view: View, item?: string, tab?: string) {
  window.location.hash = routeFor(project, view, item, tab);
}
export function personalChatRoute(conversation?: string, project?: string) {
  return '#/personal-chat' + (conversation ? '/' + encodeURIComponent(conversation) : '')
    + (project ? '?' + new URLSearchParams({ project }) : '');
}
// Session-scoped identifiers only. Resolve all labels through the current catalog, never an old snapshot.
export type RecentWork = { project: string; view: 'discussion' | 'ticket' | 'personal'; item?: string };

export function recentDestination(last: RecentWork | undefined,
  projects: readonly { id: string; title: string; topics: readonly { id: string; title: string }[] }[],
  tickets: readonly { id: string; title: string; work: { project: string }; materialHidden?: boolean }[]) {
  const project = projects.find(p => p.id === last?.project);
  if (!last || !project) return;
  if (last.view === 'ticket') {
    const ticket = tickets.find(t => t.work.project === project.id && t.id === last.item);
    if (!ticket || ticket.materialHidden) return;
    return { title: ticket.title, href: routeFor(project.id, 'work', ticket.id), source: project.title };
  }
  if (last.view === 'personal' && last.item && /^[a-f0-9]{32}$/.test(last.item))
    return { title: '个人会话', href: personalChatRoute(last.item, project.id), source: '仅本人可见' };
  if (last.view !== 'discussion') return;
  const topic = project.topics.find(row => row.id === last.item);
  if (last.item && !topic) return;
  return { title: topic?.title ?? '项目讨论', source: project.title,
    href: routeFor(project.id, 'chat', topic?.id, topic ? undefined : 'project') };
}

export type ChatPosition = { scope?: 'personal' | 'team'; topic?: string; personal?: string };

// Store references only. Detail loaders remain responsible for current read access.
export function chatLocations(project: Pick<Project, 'id' | 'topics'>, position: ChatPosition) {
  const topic = project.topics.find(row => row.id === position.topic)?.id;
  const personal = personalChatRoute(position.personal && /^[a-f0-9]{32}$/.test(position.personal) ? position.personal : undefined, project.id);
  const team = routeFor(project.id, 'chat', topic, topic ? undefined : 'project');
  const recent = position.scope === 'personal' ? personal : team;
  return { team, personal, recent };
}

export function agentSettingsRoute(tab: 'agent' | 'workers' | 'router', project: string) {
  return settingsRoute(tab === 'router' ? 'platform' : 'account', tab, workspaceReturn(window.location.hash), project);
}
export function workspaceReturn(hash: string | null) {
  if (hash && hash.length <= 1000 && /^#\/(?:[\w-]+\/(?:home|inbox|work|knowledge|agents|project|accounts|chat)(?:\/[\w-]+)?|personal-chat(?:\/[a-f0-9]{32})?)(?:\?[^\s#]*)?$/.test(hash)) return hash;
}
export function settingsRoute(view: GlobalView, tab?: string, from?: string, project?: string) {
  const returnTo = workspaceReturn(from ?? null);
  const params = new URLSearchParams({ ...(tab && { tab }), ...(project && { project }), ...(returnTo && { returnTo }) });
  return '#/' + view + (params.size ? '?' + params : '');
}
export function projectWorkRoute(project: string, topic?: string) {
  return routeFor(project, 'work') + '?' + new URLSearchParams({ scope: 'project', ...(topic && { topic }) });
}
export function decisionRoute(d: Pick<Decision, 'kind' | 'ticket' | 'project' | 'id' | 'acceptanceRevision'>, origin: string) {
  if (d.kind === 'membership' || d.kind === 'feedback' || d.kind === 'intake' || d.kind === 'channel') return;
  if (d.ticket) {
    const tab = d.kind === 'access' ? 'context' : d.kind === 'acceptance' ? 'verification' : d.kind === 'delivery' || d.kind === 'approval' ? 'delivery' : 'activity';
    return workFromInbox(routeFor(d.project, 'work', d.ticket, tab), origin, d.id, d.acceptanceRevision);
  }
  if (d.kind === 'budget') return routeFor(d.project, 'project', undefined, 'usage');
}

export function workFromInbox(href: string, project?: string, decision?: string, revision?: string) {
  if (!project) return href;
  return href + (href.includes('?') ? '&' : '?') + new URLSearchParams({ fromInbox: project,
    ...(decision && { decision }), ...(revision && { review: revision }) });
}
export function conversationRoute(origin: ConversationOrigin) {
  const href = routeFor(origin.project, 'chat', origin.item, !origin.item && origin.tab === 'project' ? 'project' : undefined);
  if (origin.message) return href + (href.includes('?') ? '&' : '?') + 'message=' + encodeURIComponent(origin.message);
  return origin.item && origin.reply ? href + '?reply=' + encodeURIComponent(origin.reply) : href;
}
export function withConversationOrigin(href: string, origin?: ConversationOrigin) {
  if (!origin) return href;
  return href + (href.includes('?') ? '&' : '?') + new URLSearchParams({ fromChat: conversationRoute(origin) });
}
export function runRoute(project: string, ticket: string, run: number, attempt?: number) {
  return routeFor(project, 'work', ticket, 'execution') + '&run=' + run + (attempt === undefined ? '' : '&attempt=' + attempt);
}
export function deliveryVersionRoute(project: string, ticket: string, revision: string) {
  return routeFor(project, 'work', ticket, 'delivery') + '&revision=' + encodeURIComponent(revision);
}
function subscribe(listener: () => void) {
  window.addEventListener('hashchange', listener);
  return () => window.removeEventListener('hashchange', listener);
}
export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash);
  const [pathname, search] = hash.slice(2).split('?');
  try {
    const params = new URLSearchParams(search);
    if (pathname === 'inbox') return { project: '', view: 'inbox' };
    if (!pathname) return { project: '', view: 'home' };
    const personal = /^personal-chat(?:\/([a-f0-9]{32}))?$/.exec(pathname ?? '');
    if (personal) return { project: params.get('project') ?? '', view: 'chat', personalChat: true, item: personal[1] };
    if (pathname === 'platform' || pathname === 'account')
      return { project: params.get('project') ?? '', view: 'inbox', global: pathname, tab: params.get('tab') ?? undefined,
        returnTo: workspaceReturn(params.get('returnTo')) };
    const [project = '', view = 'inbox', item] = (pathname ?? '').split('/').map(decodeURIComponent);
    const tab = params.get('tab') ?? undefined;
    const projectDiscussion = view === 'project' && tab === 'chat';
    const originMatch = view === 'work'
      ? /^#\/([\w-]+)\/chat(?:\/([\w-]+))?(?:\?(?:(?:tab=(project)(?:&message=([a-f0-9]{32}))?)|reply=([a-f0-9]{32})|message=([a-f0-9]{32})))?$/.exec(params.get('fromChat') ?? '') : null;
    const conversationOrigin = originMatch ? { project: originMatch[1]!, item: originMatch[2], tab: originMatch[3], message: originMatch[4] ?? originMatch[6], reply: originMatch[5] } : undefined;
    const consultation = /^([a-z0-9-]{1,80})\.([a-f0-9]{64})$/.exec(params.get('consultation') ?? '');
    const positive = (key: string) => {
      const value = Number(params.get(key));
      return Number.isSafeInteger(value) && value > 0 ? value : undefined;
    };
    const token = (name: string, pattern: RegExp) => {
      const value = params.get(name);
      return value && pattern.test(value) ? value : undefined;
    };
    return { project, view: projectDiscussion ? 'chat' : Object.hasOwn(titles, view) ? view as View : 'inbox', item,
      welcome: view === 'chat' && params.get('welcome') === '1',
      tab: projectDiscussion ? (item ? undefined : 'project') : tab,
      run: positive('run'), attempt: positive('attempt'), revision: params.get('revision') ?? undefined,
      message: token('message', /^[a-f0-9]{32}$/), reply: params.get('reply') ?? undefined, participant: params.get('agent') ?? undefined, conversationOrigin,
      ...(view === 'inbox' && { decision: token('decision', /^[a-f0-9]{32}$/),
        inboxScope: params.get('scope') === 'project' ? 'project' as const : params.get('scope') === 'all' ? 'all' as const : undefined }),
      ...(view === 'work' && {
        workTopic: token('topic', /^[\w-]{1,80}$/), projectWork: params.get('scope') === 'project', myWork: params.get('scope') === 'mine',
        inboxOrigin: token('fromInbox', /^[\w-]{1,80}$/), decision: token('decision', /^[a-f0-9]{32}$/),
        verificationCase: token('case', /^(browser|manual):[a-z][a-z0-9-]{0,47}$/),
        reviewRevision: token('review', /^[a-f0-9]{64}$/),
      }),
      ...(consultation && { consultation: { ticket: consultation[1]!, revision: consultation[2]! } }) };
  } catch { return { project: '', view: 'inbox' }; }
}
