import { z } from 'zod';
import { key, type Trigger } from '../../upstream/superagent/src/core/index.ts';
import { command } from '../commands.ts';
import { githubAddress, githubCommentTrigger, githubIssueTrigger, githubPullTrigger } from '../upstream.ts';
import type { ChannelRef, PlatformActor } from './channel-links.ts';

const repositoryName = /^(?:[\w.-]+)\/[\w.-]+$/;
const sender = z.object({ id: z.number().int().positive(), login: z.string(), type: z.literal('User') });
const messageSchema = z.object({
  id: z.number().int().positive(), user: sender.nullable().catch(null), body: z.string().nullish(),
  node_id: z.string().min(1).optional(),
  html_url: z.string(), created_at: z.iso.datetime(), updated_at: z.iso.datetime(),
  number: z.number().int().positive().optional(), title: z.string().optional(),
  issue_url: z.string().optional(), pull_request_url: z.string().optional(), pull_request: z.unknown().optional(),
  in_reply_to_id: z.number().int().positive().nullish(), commit_id: z.string().regex(/^[a-f0-9]{40}$/).nullish(),
  performed_via_github_app: z.unknown().optional(),
  state: z.enum(['open','closed']).optional(), state_reason: z.string().nullish(),
});

type Repository = { id: string; name: string };
const repositorySchema = z.object({ id: z.number().int().positive(), full_name: z.string().regex(repositoryName) });
export type GitHubInput = { repository: Repository; trigger: Trigger; sender: PlatformActor; origin: ChannelRef; text: string;
  note?: boolean; revision?: string; evidence?: 'issue' | 'pull' };
const pullRevision = z.object({
  id: z.number().int().positive(), number: z.number().int().positive(),
  html_url: z.string(), updated_at: z.iso.datetime(),
  head: z.object({ sha: z.string().regex(/^[a-f0-9]{40}$/) }).optional(),
});
const openingNode = z.object({
  __typename: z.enum(['Issue', 'PullRequest']), number: z.number(), body: z.string(),
  createdAt: z.iso.datetime(), lastEditedAt: z.iso.datetime().nullable(),
  repository: z.object({ nameWithOwner: z.string() }),
});
const openingQuery = `query($id: ID!) { node(id: $id) {
  __typename
  ... on Issue { number body createdAt lastEditedAt repository { nameWithOwner } }
  ... on PullRequest { number body createdAt lastEditedAt repository { nameWithOwner } }
} }`;

function reference(repository: Repository, number: number, pr: boolean, url?: string): ChannelRef {
  return {
    key: 'github:' + repository.id + ':' + number,
    label: repository.name + ' #' + number,
    url: url ?? 'https://github.com/' + repository.name + (pr ? '/pull/' : '/issues/') + number,
  };
}
function evidenceInput(repository: Repository, origin: ChannelRef, item: { id: number; updated_at: string }, kind: 'issue' | 'pull'): GitHubInput {
  const trigger: Trigger = { id: key('github-evidence', kind, repository.id, String(item.id), item.updated_at), source: 'github',
    threads: [{ source: 'github', id: origin.key.slice('github:'.length) }], actor: { source: 'github', id: '' },
    human: false, text: '', at: item.updated_at, meta: {} };
  return { repository, trigger, origin, text: '', evidence: kind,
    sender: { provider: 'github', namespace: 'github.com', id: '', label: '' } };
}

async function originalOpening(repository: Repository, item: z.infer<typeof messageSchema>, pr: boolean) {
  if (!item.node_id) throw new Error('缺少 GitHub 来源编号，无法确认正文是否修改。');
  const raw = await command('gh', ['api', 'graphql', '-f', 'query=' + openingQuery, '-f', 'id=' + item.node_id]);
  const { data: { node } } = z.object({ data: z.object({ node: openingNode.nullable() }) }).parse(JSON.parse(raw));
  if (!node || node.lastEditedAt) return false;
  if (node.__typename !== (pr ? 'PullRequest' : 'Issue') || node.number !== item.number
    || node.repository.nameWithOwner.toLowerCase() !== repository.name.toLowerCase()
    || Date.parse(node.createdAt) !== Date.parse(item.created_at)
    || node.body.trim() !== (item.body ?? '').trim())
    throw new Error('GitHub 来源正在变化，稍后重新确认正文。');
  return true;
}

export async function githubInputs(repository: Repository, raw: unknown, comments: boolean, since: string,
  seen: (triggerId: string) => boolean = () => false) {
  const inputs: GitHubInput[] = [];
  for (const value of z.array(z.unknown()).parse(raw)) {
    const parsed = messageSchema.safeParse(value);
    if (!parsed.success) continue;
    const item = parsed.data;
    const targetUrl = item.pull_request_url ?? item.issue_url ?? item.html_url;
    const target = githubAddress(targetUrl, repository.name);
    if (!target || (comments ? !!item.number : item.number !== target.number)) continue;

    const text = (item.body ?? '').trim();
    const pr = target.pr || !!item.pull_request || /\/pull\//.test(item.html_url);
    const origin = reference(repository, target.number, pr);
    if (!comments && !pr && item.state && Date.parse(item.updated_at) >= Date.parse(since))
      inputs.push(evidenceInput(repository, origin, item, 'issue'));
    const edited = item.created_at !== item.updated_at;
    if (!item.user || item.performed_via_github_app || Date.parse(item.updated_at) < Date.parse(since)) continue;
    const kind = item.pull_request_url ? 'inline' : comments ? 'comment' : 'issue';
    const id = key('github-workbench', repository.id, String(item.id), kind);
    const explicit = /^\/(协作|绑定协作)\s/.test(text);
    if (!comments && edited) {
      // Metadata updates also change updated_at. Check the original body before treating the first sighting as a command.
      if (!explicit || seen(id) || Date.parse(item.created_at) < Date.parse(since) || !await originalOpening(repository, item, pr)) continue;
    }
    // Edited comments carry evidence because GitHub supplies the original author, not the editor.
    const authored = explicit && (!comments || !edited);
    if (!authored && (!comments || (!edited && (!text || text.length > 3500 || text.startsWith('/'))))) continue;
    if (/^\/绑定协作(?:\s|$)/.test(text) && !authored) continue;
    const message = { ...item, body: text, user: item.user };
    const native = comments
      ? githubCommentTrigger(message, { number: target.number, isPr: pr }, item.pull_request_url ? 'inline' : 'conversation', '')
      : (pr ? githubPullTrigger : githubIssueTrigger)({ ...message, number: target.number, title: item.title ?? '' }, '');
    if (!native.human) continue;
    const trigger = { ...native, id,
      text, threads: [{ source: 'github', id: origin.key.slice('github:'.length) }], addressed: 'direct' as const, at: item.created_at,
      meta: { ...native.meta, repository: repository.name, repositoryId: repository.id, platformLogin: item.user.login,
        githubComment: comments ? { kind, thread: item.in_reply_to_id ?? item.id, commit: item.commit_id ?? undefined } : undefined },
    };
    inputs.push({ repository, trigger, origin, text, ...(!authored ? { note: true } : {}), ...(comments ? { revision: item.updated_at } : {}),
      sender: { provider: 'github', namespace: 'github.com', id: String(item.user.id), label: item.user.login } });
  }
  return inputs;
}

export function githubPullChange(repository: Repository, value: unknown, since: string): GitHubInput | undefined {
  const item = pullRevision.parse(value);
  if (Date.parse(item.updated_at) < Date.parse(since)) return;
  const origin = reference(repository, item.number, true);
  const input = evidenceInput(repository, origin, item, 'pull');
  input.trigger.meta = { repository: repository.name, pullHead: item.head?.sha };
  return input;
}

async function githubRepository(name: string) {
  if (!repositoryName.test(name)) throw new Error('仓库配置无效。');
  const info = repositorySchema.parse(JSON.parse(await command('gh', ['api', 'repos/' + name, '--jq', '{id,full_name}'])));
  if (info.full_name.toLowerCase() !== name.toLowerCase()) throw new Error('仓库名称已变化，请重新核对项目来源。');
  return { id: String(info.id), name };
}

type PollStage = 'repository' | 'messages' | 'pulls' | 'delivery';
export type GitHubConnection = {
  repository: string; state: 'connecting' | 'ready' | 'unavailable' | 'disabled';
  attemptedAt?: string; lastSuccessAt?: string; cursor?: string;
  failure?: { stage: PollStage; reason: 'network' | 'rate-limit' | 'access' | 'sync'; at: string };
};

function failureReason(error: unknown): NonNullable<GitHubConnection['failure']>['reason'] {
  const message = error instanceof Error ? error.message : '';
  if (/rate limit|HTTP 429/i.test(message)) return 'rate-limit';
  if (/timeout|timed out|ETIMEDOUT|ECONN|no such host|network is unreachable|TLS|killed|signal: SIGTERM|temporary failure/i.test(message)) return 'network';
  if (/HTTP (401|403|404)|Bad credentials|authentication|gh auth login/i.test(message)) return 'access';
  return 'sync';
}

export function watchGithub(options: {
  repositories: () => string[];
  tracksPull: (origin: ChannelRef) => boolean;
  seen: (triggerId: string) => boolean;
  consume: (input: GitHubInput) => Promise<void>;
  refresh?: (repository: Repository, refreshed: ReadonlySet<string>) => Promise<void>;
  interval: number;
  checkpoint: (repository: string, cursor?: string) => { start: string; at: string } | undefined;
  log: (message: string) => void;
}) {
  const repositoryIds = new Map<string, Repository>();
  const connections = new Map<string, GitHubConnection>();
  const status = (scope = options.repositories()): GitHubConnection[] => [...new Set(scope.map(name => name.toLowerCase()))]
    .map(name => connections.get(name) ?? { repository: name, state: 'connecting' });
  let closed = false;
  let running: Promise<void> | undefined;
  async function poll() {
    for (const name of new Set(options.repositories().map(name => name.toLowerCase()))) {
      if (closed) return;
      if (!repositoryName.test(name)) continue;
      const connection: GitHubConnection = { repository: name, state: 'connecting', ...connections.get(name), attemptedAt: new Date().toISOString() };
      connections.set(name, connection);
      let stage: PollStage = 'repository';
      try {
        let repository = repositoryIds.get(name);
        if (!repository) {
          repository = await githubRepository(name);
          repositoryIds.set(name, repository);
        }
        const now = new Date().toISOString();
        const previous = options.checkpoint(repository.id) ?? options.checkpoint(repository.id, now) ?? { start: now, at: now };
        connection.cursor = previous.at;
        // Overlap each read window. The input ledger deduplicates authored commands by repository and object.
        const since = new Date(Math.max(Date.parse(previous.start), Date.parse(previous.at) - 120_000)).toISOString();
        const paths = [
          'issues?state=all&sort=updated&direction=asc',
          'issues/comments?sort=updated&direction=asc',
          'pulls/comments?sort=updated&direction=asc',
        ];
        stage = 'messages';
        const batches = await Promise.all(paths.map(url => command('gh', ['api',
          'repos/' + name + '/' + url + '&per_page=100&since=' + encodeURIComponent(since), '--paginate', '--slurp'])));
        for (const [index, raw] of batches.entries())
          for (const batch of z.array(z.unknown()).parse(JSON.parse(raw)))
            for (const input of await githubInputs(repository, batch, index > 0, since, options.seen)) {
              if (closed) return;
              await options.consume(input);
            }
        // PR list has no reliable "since" filter. Walk newest changes only until the cursor window ends.
        stage = 'pulls';
        const refreshed = new Set<string>();
        for (let page = 1; !closed; page++) {
          const raw = await command('gh', ['api', 'repos/' + name + '/pulls?state=all&sort=updated&direction=desc&per_page=50&page=' + page]);
          const items = z.array(z.unknown()).parse(JSON.parse(raw));
          const changes = items.flatMap(item => githubPullChange(repository!, item, since) ?? []);
          for (const change of changes) {
            if (options.tracksPull(change.origin)) {
              await options.consume(change);
              refreshed.add(change.origin.key);
            }
          }
          if (items.length < 50 || changes.length < items.length) break;
        }
        stage = 'delivery';
        await options.refresh?.(repository, refreshed);
        options.checkpoint(repository.id, now);
        connections.set(name, { repository: name, state: 'ready', attemptedAt: connection.attemptedAt,
          lastSuccessAt: new Date().toISOString(), cursor: now });
      } catch (error) {
        const failure = { stage, reason: failureReason(error), at: new Date().toISOString() };
        connections.set(name, { ...connection, state: 'unavailable', failure });
        options.log('GitHub 同步失败，稍后重试（' + name + ' / ' + stage + ' / ' + failure.reason + '）。');
      }
    }
  }
  const tick = () => {
    if (!running && !closed) running = poll().finally(() => { running = undefined; });
  };
  tick();
  const timer = setInterval(tick, options.interval * 1000);
  return { status, async close() { closed = true; clearInterval(timer); await running; } };
}

export async function githubReferenceDetails(text: string, repositories: string[]) {
  if (!/^https:\/\/github\.com\//i.test(text)) return;
  const address = new URL(text);
  if (address.username || address.password || address.port) return;
  address.search = '';
  for (const name of repositories) {
    const target = githubAddress(address.href, name);
    if (!target) continue;
    const repository = await githubRepository(name);
    const parsed = z.object({ number: z.number().int().positive(), pull_request: z.object({}).optional(), title: z.string(),
      state: z.enum(['open', 'closed']), updated_at: z.iso.datetime(), state_reason: z.string().nullish() })
      .parse(JSON.parse(await command('gh', ['api', 'repos/' + repository.name + '/issues/' + target.number])));
    if (parsed.number === target.number && !!parsed.pull_request === target.pr)
      return { ref: reference(repository, target.number, target.pr), title: parsed.title, state: parsed.state,
        reason: parsed.state_reason, updatedAt: parsed.updated_at };
  }
}

export async function githubReference(text: string, repositories: string[]) {
  return (await githubReferenceDetails(text, repositories))?.ref;
}

// A bounded set of candidate references, never permission to create work or to open any repository.
export async function recentGithubWork(name: string, now = Date.now()) {
  const repository = await githubRepository(name);
  const since = new Date(now - 30 * 24 * 3600_000).toISOString();
  const issues = z.array(z.object({ number: z.number().int().positive(), title: z.string(), updated_at: z.iso.datetime(),
    state: z.enum(['open', 'closed']), pull_request: z.unknown().optional() }));
  return issues.parse(JSON.parse(await command('gh', ['api', 'repos/' + name + '/issues?state=all&sort=updated&direction=desc&per_page=35&since=' + encodeURIComponent(since)])))
    .map(item => ({ ref: reference(repository, item.number, !!item.pull_request), title: item.title, state: item.state, updatedAt: item.updated_at }));
}
