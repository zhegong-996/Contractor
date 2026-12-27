import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { Collaboration } from '../../src/workbench/collaboration.ts';
import type { TicketListFilters } from '../../src/workbench/ticket-list-state.ts';
import type { permissionAdmin } from '../../src/workbench/permission-admin.ts';

export type Overview = ReturnType<Collaboration['overview']>;
export type Project = Overview['projects'][number];
export type Agent = Overview['agents'][number];
export type AgentResources = ReturnType<Collaboration['octopCatalog']>;
export type KnowledgeGraph = ReturnType<Collaboration['projectKnowledgeGraph']>;
export type TicketRow = Overview['tickets'][number];
export type Decision = Overview['needsYou'][number];
export type Ticket = ReturnType<Collaboration['detail']>;
export type ConversationMessage = ReturnType<Collaboration['conversation']>[number];
export type ConversationList = ReturnType<Collaboration['conversationIndex']>;
export type Regression = ReturnType<Collaboration['regressionList']>;
export type TicketTopicContext = ReturnType<Collaboration['ticketTopicContext']>;
export type Knowledge = ReturnType<Collaboration['browse']>[number];
export type ReadableKnowledge = Extract<Knowledge, { body: string }>;
export type Snapshot = ReturnType<Collaboration['executionSnapshot']>;
export type Usage = ReturnType<Collaboration['projectUsage']>;
export type Channels = ReturnType<Collaboration['channelView']>;
export type Imported = Awaited<ReturnType<Collaboration['importKnowledge']>>;
export type StartResult = ReturnType<Collaboration['start']>;
export type DispatchReadiness = Awaited<ReturnType<Collaboration['dispatchReadiness']>>;
export type ProjectDeliverySetup = Awaited<ReturnType<Collaboration['projectDeliverySetup']>>;
export type ProjectPlansView = Awaited<ReturnType<Collaboration['projectPlansView']>>;
export type ProjectTemplate = ReturnType<Collaboration['exportProjectTemplate']>;
export type Resource = Project['resources'][number];
export type DeviceRow = ReturnType<Collaboration['projectDevices']>[number];
export type DeviceRoute = ReturnType<Collaboration['projectDeviceRoutes']>[number];
export type TopicRule = ReturnType<Collaboration['topicRules']>[number];
export type BudgetRow = ReturnType<Collaboration['budgetPools']>[number];
export type PointPool = ReturnType<Collaboration['projectPointBudgets']>[number];
export type PointPolicy = ReturnType<Collaboration['pointPolicy']>;
export type ProjectAccess = ReturnType<Collaboration['projectAccess']>;
export type ProjectRouting = ReturnType<Collaboration['projectRouting']>;
export type ModelService = Awaited<ReturnType<Collaboration['modelServices']>>[number];
export type FigmaSourceStatus = ReturnType<Collaboration['figmaSourceStatus']>[number];
export type TopicContacts = ReturnType<Collaboration['topicContacts']>;
export type ProjectKnowledgeAccess = ReturnType<Collaboration['projectKnowledgeAccess']>;
export type PlatformMembers = ReturnType<ReturnType<typeof permissionAdmin>['list']>;
export type PlatformAudit = ReturnType<ReturnType<typeof permissionAdmin>['changes']>;
export type PersonalProfile = ReturnType<Collaboration['profiles']['own']>;
export type Session = { signedIn: boolean; actor?: string;
  org?: { id: string; name: string } | null };
export type { GitHubConnection } from '../../src/workbench/github-intake.ts';
export type MemoryRow = ReturnType<Collaboration['memoryHome']>[number];
export type KnowledgeAcceptanceRules = ReturnType<Collaboration['knowledgeAcceptanceRules']>;
export type MemoryUse = ReturnType<Collaboration['memoryUses']>[number];
export type RecallHit = Awaited<ReturnType<Collaboration['recallMemory']>>[number];

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export const mayKeepStale = (error: Error | null) => error instanceof ApiError ? error.status >= 500 : error instanceof TypeError;

const wait = (ms: number, signal?: AbortSignal | null) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
  const timer = globalThis.setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
  function stop() {
    globalThis.clearTimeout(timer);
    reject(new DOMException('Aborted', 'AbortError'));
  }
  signal?.addEventListener('abort', stop, { once: true });
});

function networkError(error: unknown) {
  return error instanceof TypeError;
}

function requestTimeoutError(ms: number) {
  return new DOMException(`Request timed out after ${ms} ms`, 'TimeoutError');
}

type Attempt<T> = (input: RequestInfo | URL, init: RequestInit) => Promise<T>;

async function fetchAttempt<T>(
  input: RequestInfo | URL,
  init: RequestInit,
  fetcher: Attempt<T>,
  timeoutMs: number,
) {
  if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  const controller = new AbortController();
  let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
  let abortFromCaller: (() => void) | undefined;
  const pending: Promise<T>[] = [
    fetcher(input, { ...init, signal: controller.signal }),
  ];

  if (init.signal) {
    pending.push(new Promise<T>((_, reject) => {
      abortFromCaller = () => {
        controller.abort(init.signal?.reason);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      init.signal!.addEventListener('abort', abortFromCaller, { once: true });
    }));
  }

  if (timeoutMs > 0) {
    pending.push(new Promise<T>((_, reject) => {
      timer = globalThis.setTimeout(() => {
        controller.abort();
        reject(requestTimeoutError(timeoutMs));
      }, timeoutMs);
    }));
  }

  try {
    return await Promise.race(pending);
  } finally {
    if (timer !== undefined) globalThis.clearTimeout(timer);
    if (abortFromCaller) init.signal?.removeEventListener('abort', abortFromCaller);
  }
}

export async function fetchWithNetworkRetry<T extends { status: number }>(
  input: RequestInfo | URL,
  init: RequestInit,
  retries: number,
  fetcher: Attempt<T>,
  sleeper: (ms: number, signal?: AbortSignal | null) => Promise<void> = wait,
  timeoutMs = 0,
) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await fetchAttempt(input, init, fetcher, timeoutMs);
      if (![408, 502, 503, 504].includes(response.status) || attempt >= retries) return response;
    } catch (error) {
      const timedOut = error instanceof DOMException && error.name === 'TimeoutError';
      if (init.signal?.aborted || (!networkError(error) && !timedOut) || attempt >= retries) throw error;
    }
    await sleeper(200 * (attempt + 1) ** 2, init.signal);
  }
}

export const safelyRepeatableRequest = (route: string, data: unknown) =>
  data === undefined || route === 'login' || /^project\/[\w-]+\/dispatch-context$/.test(route)
  || !!data && typeof data === 'object' && typeof (data as { nonce?: unknown }).nonce === 'string';

let currentActor: string | undefined;

export function receiptRoute(route: string, data: unknown) {
  if (!data || typeof data !== 'object') return;
  const { project, nonce, topic, ticket, knowledge, revision, receiptId } = data as Record<string, unknown>;
  // An acceptance is never replayed. The confirmation checks the same click by the same reviewer, on the same version.
  if (/^ticket\/[\w-]+\/accept$/.test(route) && typeof receiptId === 'string' && /^[\da-f-]{36}$/i.test(receiptId)
    && typeof revision === 'string' && /^[a-f0-9]{64}$/.test(revision)) {
    return route.replace(/\/accept$/, '/acceptance-receipt?') + new URLSearchParams({ revision, receiptId });
  }
  if (typeof nonce !== 'string' || !/^[\da-f-]{36}$/i.test(nonce) || knowledge) return;
  const match = /^project\/([\w-]+)\/(messages|consult)$/.exec(route);
  const id = match?.[1] ?? (route === 'ticket' && typeof project === 'string' ? project : undefined);
  if (!id || !/^[\w-]+$/.test(id)) return;
  const params = new URLSearchParams({ kind: match?.[2] ?? 'ticket', nonce });
  if (match && typeof topic === 'string') params.set('topic', topic);
  if (match && typeof ticket === 'string') params.set('ticket', ticket);
  return 'project/' + id + '/submission-status?' + params;
}

function expireSession() {
  currentActor = undefined;
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('contractor-session-expired'));
}

function operationName(route: string) {
  if (route === 'login' || route === 'account/activate') return '登录';
  if (route === 'ticket') return '委托';
  if (route.endsWith('/messages')) return '消息';
  if (route.endsWith('/consult')) return '咨询';
  if (route.endsWith('/accept')) return '验收';
  if (route.endsWith('/revise')) return '修改要求';
  if (/access|approval/.test(route)) return '授权';
  return '操作';
}

export async function api<T = { ok: boolean }>(route: string, data?: unknown, signal?: AbortSignal): Promise<T> {
  const read = data === undefined || route.endsWith('/dispatch-context');
  const repeatable = safelyRepeatableRequest(route, data);
  const check = receiptRoute(route, data);
  const login = route === 'login' || route === 'account/activate';
  const actor = !login && currentActor;
  if (!read && typeof navigator !== 'undefined' && navigator.onLine === false)
    throw new ApiError('网络已断开，' + operationName(route) + '未发出。请联网后再提交。', 503);
  try {
    const response = await fetchWithNetworkRetry('/api/' + route, {
      signal, cache: 'no-store',
      headers: { ...(data !== undefined && { 'content-type': 'application/json' }), ...(actor && { 'x-contractor-actor': actor }) },
      ...(data === undefined ? {} : { method: 'POST', body: JSON.stringify(data) }),
    }, repeatable && !check ? 2 : 0, async (url, init) => {
      // fetch() resolves at headers. A disconnected or stalled JSON body is still an incomplete operation.
      const result = await fetch(url, init);
      const payload = await result.json().catch(error => {
        if (init.signal?.aborted || networkError(error)) throw error;
        return undefined;
      });
      return { status: result.status, ok: result.ok, payload };
    }, wait, repeatable ? 6000 : 60_000);
    if (actor && currentActor !== actor) throw new DOMException('Aborted', 'AbortError');
    const { payload } = response;
    if (response.status === 401 && !login) expireSession();
    if (!response.ok) {
      throw new ApiError(typeof payload?.error === 'string' ? payload.error : read
        ? '暂时无法读取工作台，请重试。' : '操作未获确认，请刷新核对。', response.status);
    }
    if (payload === undefined || (route === 'session' && typeof payload?.signedIn !== 'boolean'))
      throw new ApiError(read ? '未收到完整的工作台数据，请重试。' : '未收到操作回执，请刷新核对结果。', 502);
    if (typeof window !== 'undefined') {
      if (route === 'session' && actor && payload.actor !== actor) {
        expireSession();
        return { ...payload, actor: undefined, signedIn: false } as T;
      }
      if (route === 'session' || login) currentActor = login ? payload.username : payload.actor;
      if (route === 'logout') currentActor = undefined;
    }
    return payload as T;
  } catch (error) {
    if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) throw error;
    if (actor && currentActor !== actor) throw new DOMException('Aborted', 'AbortError');
    const transport = networkError(error) || error instanceof DOMException && error.name === 'TimeoutError';
    if (!(transport || error instanceof ApiError && [408, 502, 503, 504].includes(error.status))) throw error;
    if (read) {
      if (!transport) throw error;
      throw new ApiError('连接暂时中断，页面未能更新。请联网后重新加载。', 503);
    }
    if (check && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
      try {
        const { receipt } = await api<{ receipt: T | null }>(check, undefined, signal);
        if (receipt) return receipt;
      } catch (lookup) {
        if (signal?.aborted || lookup instanceof ApiError && lookup.status < 500) throw lookup;
      }
    }
    const status = error instanceof ApiError ? error.status : 503;
    throw new ApiError(operationName(route) + '结果尚未确认。' + (login ? '请重新打开工作台核对登录状态。'
      : check ? '请联网后查看原记录，未确认前请勿重复提交。' : '请先刷新核对原记录，系统不会自动重提。'), status);
  }
}

export function useData<T>(route: string, interval?: number) {
  return useQuery({
    queryKey: [route],
    queryFn: ({ signal }) => api<T>(route, undefined, signal),
    enabled: !!route,
    gcTime: 0,
    retry: false,
    refetchInterval: interval,
  });
}

export function useTickets(filters: Omit<TicketListFilters, 'after'>, enabled = true, interval?: number) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(filters)) if (value) params.set(name, value === true ? '1' : String(value));
  const route = 'tickets?' + params.toString();
  const query = useInfiniteQuery({ queryKey: [route], initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) => api<ReturnType<Collaboration['ticketPage']>>(route + (pageParam ? '&after=' + part(pageParam) : ''), undefined, signal),
    getNextPageParam: page => page.next, enabled, retry: false, refetchInterval: interval });
  const rows = query.error instanceof ApiError && [401, 403, 404].includes(query.error.status) ? []
    : [...new Map(query.data?.pages.flatMap(page => page.rows.map(row => [row.id, row] as const))).values()];
  return { ...query, rows };
}

export function useMessages(route: string) {
  const paged = route + (route.includes('?') ? '&' : '?') + 'paged=1';
  const query = useInfiniteQuery({ queryKey: [paged], initialPageParam: undefined as number | undefined,
    queryFn: ({ signal, pageParam }) => api<ReturnType<Collaboration['conversationPage']>>(paged + (pageParam ? '&before=' + pageParam : ''), undefined, signal),
    getNextPageParam: page => page.next, retry: false, refetchInterval: 4000 });
  const rows = query.data && [...new Map(query.data.pages.slice().reverse().flatMap(page => page.rows.map(row => [row.id, row] as const))).values()];
  return { ...query, rows };
}

export function useConversations(filters: { project?: string; q?: string; archived: boolean }) {
  const params = new URLSearchParams();
  if (filters.project) params.set('project', filters.project);
  if (filters.q) params.set('q', filters.q);
  if (filters.archived) params.set('archived', '1');
  const route = 'conversations?' + params.toString();
  const query = useInfiniteQuery({ queryKey: [route], initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) => api<ConversationList>(route + (pageParam ? (params.size ? '&' : '') + 'after=' + part(pageParam) : ''), undefined, signal),
    getNextPageParam: page => page.next, retry: false, refetchInterval: 8000 });
  const rows = query.error ? [] : [...new Map(query.data?.pages.flatMap(page =>
    page.rows.map(row => [row.project + ':' + row.scope, row] as const))).values()];
  return { ...query, rows };
}

export function readable(entry: Knowledge): entry is ReadableKnowledge { return 'body' in entry; }
export const uid = () => crypto.randomUUID();
export const part = (value: string) => encodeURIComponent(value);
