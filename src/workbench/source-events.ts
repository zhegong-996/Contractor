import { timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { digest } from './knowledge.ts';
import { WorkbenchError } from './errors.ts';
import type { Project } from './config.ts';
import { githubApi } from '../github.ts';

export const observedSource = z.enum(['github', 'figma']);
export const sourceModeEdit = z.object({ source: observedSource, observe: z.boolean(), revision: z.number().int().nonnegative() }).strict();
export type Origin = z.infer<typeof observedSource> | 'web';
export const figmaChange = z.object({
  event_type: z.enum(['PING', 'FILE_VERSION_UPDATE', 'FILE_UPDATE', 'FILE_DELETE']),
  timestamp: z.iso.datetime({ offset: true }), webhook_id: z.string().min(1).max(128),
  file_key: z.string().regex(/^[A-Za-z0-9]{1,128}$/).optional(), version_id: z.string().regex(/^[A-Za-z0-9-]{1,120}$/).optional(),
}).refine(e => e.event_type === 'PING' || !!e.file_key && (e.event_type !== 'FILE_VERSION_UPDATE' || !!e.version_id));
export const aclChange = z.object({
  resource: z.string().min(1).max(200), path: z.string().min(1).max(500).optional(),
  sequence: z.number().int().positive(), allowed: z.boolean(),
}).strict();

export function verifySourceKey(expected: string | undefined, supplied: unknown) {
  if (!expected || expected.length < 32 || typeof supplied !== 'string' ||
    !timingSafeEqual(Buffer.from(digest(expected)), Buffer.from(digest(supplied))))
    throw new WorkbenchError('来源凭据无效。', 403);
}

type Evidence = { repository: string; branch?: string; sha?: string; at: string; basis: 'comment' | 'pull' | 'observed' | 'unknown' };
type Observation = { source: Origin; event: string; at: string; topic?: string; revision?: string;
  decision: 'would_attach' | 'would_review' | 'received' | 'revoked' | 'recheck'; evidence?: Evidence[] };

export class SourceEvents {
  private readonly reads = new Map<string, Promise<Evidence>>();
  constructor(private db: DatabaseSync, private read = githubApi) {
    db.exec(`CREATE TABLE IF NOT EXISTS workbench_source_mode(
      project TEXT PRIMARY KEY, revision INTEGER NOT NULL, sources TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS workbench_source_event(
      seq INTEGER PRIMARY KEY, project TEXT NOT NULL, stamp TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(project,stamp));
      CREATE INDEX IF NOT EXISTS workbench_source_recent ON workbench_source_event(project,seq);
      CREATE TABLE IF NOT EXISTS workbench_source_acl(
        scope TEXT PRIMARY KEY, serial INTEGER NOT NULL, generation INTEGER NOT NULL, allowed INTEGER NOT NULL);`);
  }
  mode(project: Project) {
    const row = this.db.prepare('SELECT revision,sources FROM workbench_source_mode WHERE project=?').get(project.id);
    const managed = project.observeSources ?? [];
    const extra = row ? z.array(z.string()).parse(JSON.parse(String(row.sources)))
      .filter((source): source is z.infer<typeof observedSource> => observedSource.safeParse(source).success) : [];
    return { managed, observe: [...new Set([...managed, ...extra])], revision: Number(row?.revision ?? 0) };
  }
  setMode(project: Project, input: z.infer<typeof sourceModeEdit>) {
    const { source, observe, revision } = sourceModeEdit.parse(input);
    const mode = this.mode(project);
    if (revision !== mode.revision) throw new WorkbenchError('来源设置已更新，请刷新。', 409);
    if (mode.managed.includes(source)) throw new WorkbenchError('部署配置要求保持观察。', 403);
    const sources = mode.observe.filter(item => item !== source && !mode.managed.includes(item));
    if (observe) sources.push(source);
    this.db.prepare('INSERT OR REPLACE INTO workbench_source_mode VALUES(?,?,?)').run(project.id, revision + 1, JSON.stringify(sources));
    return this.mode(project);
  }
  observed(project: string, source: Origin, event: string, revision?: string) {
    const row = this.db.prepare('SELECT data FROM workbench_source_event WHERE project=? AND stamp=?')
      .get(project, digest([source, event, revision]));
    if (!row) return;
    const { decision } = JSON.parse(String(row.data)) as Observation;
    return decision === 'would_attach' || decision === 'would_review' ? decision : undefined;
  }
  record(project: string, row: Observation) {
    // Only fingerprints and routing evidence. Never copy the chat body, webhook secret or private notes.
    const stamp = digest([row.source, row.event, row.revision]);
    return !!this.db.prepare('INSERT OR IGNORE INTO workbench_source_event(project,stamp,data) VALUES(?,?,?)')
      .run(project, stamp, JSON.stringify({ ...row, event: digest(row.event) })).changes;
  }
  has(project: string, source: Origin, event: string, revision?: string) {
    return !!this.db.prepare('SELECT 1 FROM workbench_source_event WHERE project=? AND stamp=?')
      .get(project, digest([source, event, revision]));
  }
  recent(project: string, before = Number.MAX_SAFE_INTEGER) {
    return this.db.prepare('SELECT seq,data FROM workbench_source_event WHERE project=? AND seq<? ORDER BY seq DESC LIMIT 50')
      .all(project, before).map(row => ({ ...JSON.parse(String(row.data)) as Observation, seq: Number(row.seq) }));
  }
  permission(project: string, resource: string, file?: string) {
    const scope = digest([project, resource, file]);
    const row = this.db.prepare('SELECT * FROM workbench_source_acl WHERE scope=?').get(scope);
    return { scope, generation: Number(row?.generation ?? 0), serial: Number(row?.serial ?? 0), allowed: !row || !!row.allowed };
  }
  change(project: string, update: z.infer<typeof aclChange>, source: Origin) {
    const old = this.permission(project, update.resource, update.path);
    if (update.sequence < old.serial || update.sequence === old.serial && update.allowed === old.allowed) return false;
    if (update.sequence === old.serial) throw new WorkbenchError('相同来源序号的授权状态冲突。', 409);
    const generation = old.generation + Number(!update.allowed && old.allowed);
    this.db.prepare('INSERT OR REPLACE INTO workbench_source_acl VALUES(?,?,?,?)')
      .run(old.scope, update.sequence, generation, Number(update.allowed));
    this.record(project, { source, event: old.scope, revision: String(update.sequence), at: new Date().toISOString(),
      decision: update.allowed ? 'recheck' : 'revoked' });
    return true;
  }
  observing(project: Project, source: Origin, event: string, at: string, topic?: string, revision?: string, conflict = false) {
    if (source === 'web') return false;
    if (!this.mode(project).observe.includes(source))
      return source === 'github' && !!this.observed(project.id, source, event, revision);
    this.record(project.id, { event, source, topic, at, revision, decision: conflict ? 'would_review' : 'would_attach' });
    return true;
  }

  // A late branch read cannot establish the historical HEAD. Do not use it in the acceptance gate.
  async capture(project: string, message: Pick<Observation, 'event' | 'source' | 'at' | 'topic' | 'revision'>,
    targets: { repository: string; branch: string }[], comment?: { repository: string; sha: string; pull?: boolean }) {
    const stamp = digest([message.source, message.event, message.revision]);
    const evidence: Evidence[] = [];
    if (comment && /^[a-f0-9]{40}$/.test(comment.sha)) evidence.push({
      repository: comment.repository, sha: comment.sha, basis: comment.pull ? 'pull' : 'comment',
      at: comment.pull ? new Date().toISOString() : message.at,
    });
    const pending = targets.map(({ repository, branch }): Evidence =>
      ({ repository, branch, basis: 'unknown', at: new Date().toISOString() }));
    // Persist the event before any I/O. A restart during sampling leaves an explicit unknown.
    if (!this.record(project, { ...message, evidence: [...evidence, ...pending], decision: 'received' }) || !targets.length) return;
    const checked = await Promise.all(targets.map(async ({ repository, branch }) => {
      const id = digest([repository, branch]);
      let task = this.reads.get(id);
      if (!task) {
        task = (async (): Promise<Evidence> => {
          try {
            const raw = await this.read(repository, 'branches/' + encodeURIComponent(branch));
            const sha = z.string().regex(/^[0-9a-f]{40}$/).parse(raw?.commit?.sha);
            return { repository, branch, sha, basis: 'observed', at: new Date().toISOString() };
          } catch { return { repository, branch, basis: 'unknown', at: new Date().toISOString() }; }
        })().finally(() => this.reads.delete(id));
        this.reads.set(id, task);
      }
      return task;
    }));
    this.db.prepare("UPDATE workbench_source_event SET data=json_set(data,'$.evidence',json(?)) WHERE project=? AND stamp=?")
      .run(JSON.stringify([...evidence, ...checked]), project, stamp);
  }
}
