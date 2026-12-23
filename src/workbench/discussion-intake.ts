import { z } from 'zod';
import { FeishuSources, withFeishuReads } from '../feishu-sources.ts';
import { feishuChatLink, feishuHistory, feishuTrigger, feishuTriggerId, type NativeTrigger } from '../upstream.ts';
import type { Trigger } from '../../upstream/superagent/src/core/index.ts';
import { yieldsToPeer, answerHint, channelCommand, feishuCommandText, feishuConsultation, type ChannelRef, type PlatformActor } from './channel-links.ts';
import type { FeishuHistoryReader, Project, Settings } from './config.ts';
import type { ProjectResource } from './project-resources.ts';

export type DiscussionInput = { trigger: Trigger; origin: ChannelRef; sender: PlatformActor; history?: boolean; updatedAt?: number;
  command?: ReturnType<typeof channelCommand>; answer?: string; consultation?: ReturnType<typeof feishuConsultation> };
export type DiscussionThread = { id: string; root: string; at: number };
const threadKey = /^omt_[A-Za-z0-9_-]+$/;
export function discussionThread(meta: Record<string, unknown>, at: number): DiscussionThread | undefined {
  const id = meta.threadId;
  const root = meta.rootId || meta.messageId;
  if (typeof id === 'string' && threadKey.test(id) && typeof root === 'string' && /^om_[A-Za-z0-9_-]+$/.test(root)
    && Number.isFinite(at)) return { id, root, at };
}
export type SourceFact = { kind: 'material' | 'github'; key: string; title: string; text?: string; revision?: string; url?: string; knowledge?: true;
  messages?: string[]; exact?: boolean };

function threadLink(chat: string, thread: unknown, position?: string) {
  if (typeof thread !== 'string' || !threadKey.test(thread) || !/^oc_[A-Za-z0-9_-]+$/.test(chat)) return;
  const url = new URL('https://applink.feishu.cn/client/thread/open');
  for (const [name, value] of Object.entries({ open_chat_id: chat, open_thread_id: thread, openchatid: chat, openthreadid: thread }))
    url.searchParams.set(name, value);
  if (position !== undefined) url.searchParams.set('thread_position', position);
  return url.href;
}

export function discussionInput(trigger: Trigger, app: string, senderApp = app): DiscussionInput {
  const chat = String(trigger.meta.chatId);
  const topic = threadLink(chat, trigger.meta.threadId);
  return {
    trigger,
    sender: { provider: 'feishu', namespace: senderApp, id: trigger.actor.id, label: trigger.actor.id },
    origin: { key: 'feishu:' + app + ':' + trigger.threads[0]!.id,
      label: trigger.url ? '飞书原消息' : topic ? '飞书原话题' : '飞书群', url: trigger.url ?? topic ?? feishuChatLink('feishu', chat) },
  };
}

const pageSchema = z.object({ ok: z.literal(true), identity: z.literal('user'), data: z.object({
  items: z.array(z.unknown()), has_more: z.boolean().default(false), page_token: z.string().optional(),
}) });
const rawMessage = z.looseObject({ chat_id: z.string(), msg_type: z.string(), message_position: z.string().regex(/^-?\d+$/).optional(),
  thread_message_position: z.string().regex(/^-?\d+$/).optional(),
  message_id: z.string(), update_time: z.string().regex(/^\d+$/).optional(),
  sender: z.looseObject({ id: z.string(), sender_type: z.string(), id_type: z.string().optional() }) });
const tombstone = z.object({ chat_id: z.string(), message_id: z.string(), deleted: z.literal(true) });

type History = FeishuHistoryReader;
type Feishu = NonNullable<Settings['feishu']>;

async function confirmReader(reader: FeishuSources, history: History) {
  const login = await reader.cached('identity:' + history.profile, () =>
    reader.command(['whoami', '--as', 'user', '--profile', history.profile]));
  if (login.identity !== 'user' || !login.available || login.appId !== history.appId || login.onBehalfOf?.openId !== history.userOpenId)
    throw new Error('飞书群补读身份已变化');
}

function historyMessages(items: unknown[], history: History, feishu: Feishu, chat: string, start: number, end: number,
  expected?: ReadonlySet<string>, thread?: DiscussionThread) {
  const inputs: DiscussionInput[] = [];
  const withdrawn: string[] = [];
  const threads: DiscussionThread[] = [];
  for (const row of items) {
    const envelope = z.object({ chat_id: z.string(), thread_id: z.string().optional(),
      root_id: z.string().optional(), message_id: z.string(), create_time: z.string().regex(/^\d+$/).optional() }).safeParse(row);
    if (!envelope.success || envelope.data.chat_id !== chat) continue;
    const { thread_id, root_id, message_id, create_time } = envelope.data;
    if (thread && (thread_id && thread_id !== thread.id || (root_id || message_id) !== thread.root)) continue;
    const found = discussionThread({ threadId: thread_id, rootId: root_id, messageId: message_id }, Number(create_time));
    if (found) threads.push(found);
    const removed = tombstone.safeParse(row);
    if (removed.success) {
      const { chat_id, message_id } = removed.data;
      if (chat_id === chat && (!expected || expected.has(message_id))) withdrawn.push(feishuTriggerId(message_id));
      continue;
    }
    const raw = rawMessage.safeParse(row);
    if (!raw.success || raw.data.chat_id !== chat || raw.data.msg_type !== 'text'
      || (expected && !expected.has(raw.data.message_id))) continue;
    const native = feishuHistory(row, chat);
    if (!native || native.deleted) continue;
    const sender = raw.data.sender;
    if (sender.sender_type !== 'user' || (sender.id_type && sender.id_type !== 'open_id')) continue;
    const event = native.event as Record<string, unknown> & { mentions?: { id: string; key?: string; name?: string }[]; content: string };
    const trigger = feishuTrigger(thread ? { ...event, thread_id: thread.id,
      ...(message_id !== thread.root && { root_id: thread.root }) } : event, feishu.botId, feishu.appId) as (NativeTrigger & Trigger) | undefined;
    if (!trigger || Date.parse(trigger.at) < start || Date.parse(trigger.at) >= end) continue;
    const position = raw.data.thread_message_position;
    if (!trigger.url && position !== undefined && Number(position) >= 0) {
      trigger.url = threadLink(chat, trigger.meta.threadId, position);
    }
    if (!trigger.url && raw.data.message_position && Number(raw.data.message_position) >= 0) {
      const url = new URL(feishuChatLink('feishu', chat));
      url.searchParams.set('position', raw.data.message_position);
      trigger.url = url.href;
    }
    // The reader's application scopes its Open IDs, even though the message and thread IDs are shared.
    const updatedAt = raw.data.update_time && Number(raw.data.update_time);
    const text = feishuCommandText(event.content, event.mentions?.find(mention => mention.id === feishu.botId || mention.id === feishu.appId));
    if (yieldsToPeer(event.mentions ?? [], feishu) || answerHint(text, false, trigger.meta.rootId)) continue;
    const command = channelCommand(text);
    const answer = /^\/答\s+([\s\S]{1,3500})$/.exec(text)?.[1];
    inputs.push({ ...discussionInput(trigger, feishu.appId, history.appId), history: true,
      ...(command?.kind === 'work' && { command }), ...(answer && !command && { answer }),
      consultation: feishuConsultation(text),
      updatedAt: typeof updatedAt === 'number' && Number.isSafeInteger(updatedAt) ? updatedAt : undefined });
  }
  return { inputs, withdrawn, threads };
}

export async function readDiscussionHistory(reader: FeishuSources, history: History, feishu: Feishu, chat: string, start: number, end: number,
  signal?: AbortSignal) {
  signal?.throwIfAborted();
  await confirmReader(reader, history);
  const inputs: DiscussionInput[] = [];
  const withdrawn: string[] = [];
  const threads: DiscussionThread[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    signal?.throwIfAborted();
    const params = { container_id_type: 'chat', container_id: chat, sort_type: 'ByCreateTimeAsc', page_size: 50,
      start_time: String(Math.floor(start / 1000)), end_time: String(Math.ceil(end / 1000)), page_token: cursor };
    const page = pageSchema.parse(await reader.command(['api', 'GET', '/open-apis/im/v1/messages', '--params', JSON.stringify(params),
      '--as', 'user', '--profile', history.profile, '--format', 'json'])).data;
    if (page.has_more && (!page.page_token || cursors.has(page.page_token))) throw new Error('飞书群补读分页不完整');
    cursor = page.has_more ? page.page_token : undefined;
    if (cursor) cursors.add(cursor);
    if (cursors.size >= 100) throw new Error('飞书补读超过单次分页上限');
    const batch = historyMessages(page.items, history, feishu, chat, start, end);
    inputs.push(...batch.inputs);
    withdrawn.push(...batch.withdrawn);
    threads.push(...batch.threads);
  } while (cursor);
  return { inputs, withdrawn, threads };
}

export async function readDiscussionThread(reader: FeishuSources, history: History, feishu: Feishu, chat: string,
  thread: DiscussionThread, start: number, end: number, signal: AbortSignal) {
  await confirmReader(reader, history);
  const inputs: DiscussionInput[] = [];
  const withdrawn: string[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    signal.throwIfAborted();
    const params = { container_id_type: 'thread', container_id: thread.id, sort_type: 'ByCreateTimeDesc',
      page_size: 50, page_token: cursor };
    const page = pageSchema.parse(await reader.command(['api', 'GET', '/open-apis/im/v1/messages', '--params', JSON.stringify(params),
      '--as', 'user', '--profile', history.profile, '--format', 'json'])).data;
    const batch = historyMessages(page.items, history, feishu, chat, start, end, undefined, thread);
    inputs.push(...batch.inputs);
    withdrawn.push(...batch.withdrawn);
    const last = z.object({ chat_id: z.literal(chat), create_time: z.string().regex(/^\d+$/) }).safeParse(page.items.at(-1));
    if (last.success && Number(last.data.create_time) < start) break;
    if (page.has_more && (!page.page_token || cursors.has(page.page_token))) throw new Error('飞书话题分页不完整');
    cursor = page.has_more ? page.page_token : undefined;
    if (cursor) cursors.add(cursor);
    if (cursors.size >= 100) throw new Error('飞书话题超过单次分页上限');
  } while (cursor);
  return { inputs, withdrawn };
}

export async function refreshDiscussionMessages(reader: FeishuSources, history: History, feishu: Feishu, chat: string, ids: string[]) {
  const inputs: DiscussionInput[] = [];
  const withdrawn: string[] = [];
  const threads: DiscussionThread[] = [];
  if (!ids.length) return { inputs, withdrawn, threads };
  await confirmReader(reader, history);
  for (let offset = 0; offset < ids.length; offset += 50) {
    const message_ids = ids.slice(offset, offset + 50);
    const page = pageSchema.parse(await reader.command(['api', 'GET', '/open-apis/im/v1/messages/mget',
      '--params', JSON.stringify({ message_ids }), '--as', 'user', '--profile', history.profile, '--format', 'json'])).data;
    const batch = historyMessages(page.items, history, feishu, chat, -Infinity, Infinity, new Set(message_ids));
    inputs.push(...batch.inputs);
    withdrawn.push(...batch.withdrawn);
    threads.push(...batch.threads);
  }
  // An omitted item is ambiguous (it can be a permission change). Only a confirmed tombstone withdraws a source.
  return { inputs, withdrawn, threads };
}

export async function readDiscussionDocuments(reader: FeishuSources, history: History, refs: ProjectResource[]): Promise<SourceFact[]> {
  return withFeishuReads(async () => {
    const settled = await Promise.allSettled(refs.map(async ref => {
      const address = new URL(ref.url!);
      const [, , token] = address.pathname.split('/');
      const { profile, appId, userOpenId } = history;
      const document = await reader.read({ provider: 'feishu', kind: 'docx', profile, appId, userOpenId, token,
        block: address.hash.slice(1) || undefined, messageIds: [], url: ref.url!, title: ref.label ?? '项目文档' });
      return { kind: 'material' as const, key: ref.externalId, title: document.title,
        revision: document.revision, text: document.body.slice(0, 2100), url: ref.url };
    }));
    return settled.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
  });
}
