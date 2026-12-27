import type { SuperAgentStore } from '../superagent-ports.ts';
import { key } from '../../upstream/superagent/src/core/index.ts';
import type { Work } from './work-types.ts';

export type FeedbackSentiment = 'up' | 'down';
export type FeedbackRow = {
  ticket: string; project: string; actor: string; revision: string; agent: string;
  sentiment: FeedbackSentiment; note?: string; at: string;
};
export type FeedbackCycle = { day: string; state: 'quiet' | 'considered'; subject?: string; summary?: string; since?: string; at: string };

/**
 * 反馈闭环账本：点赞/点踩 → 每日聚合 → 维护人决定改进动作（忽略或转工单）。
 * 聚合由 feedback_cycle 表按天幂等，重启与重复触发不会重复派发。
 */
export function openFeedback(store: Pick<SuperAgentStore, 'db'>) {
  store.db.exec(`
    CREATE TABLE IF NOT EXISTS workbench_ticket_feedback (
      ticket TEXT NOT NULL, project TEXT NOT NULL, actor TEXT NOT NULL, revision TEXT NOT NULL,
      agent TEXT NOT NULL, sentiment TEXT NOT NULL, note TEXT, at TEXT NOT NULL,
      PRIMARY KEY (ticket, actor, revision)
    );
    CREATE INDEX IF NOT EXISTS workbench_feedback_project ON workbench_ticket_feedback(project, at);
    CREATE TABLE IF NOT EXISTS workbench_feedback_cycle (project TEXT NOT NULL, day TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(project, day));
  `);
  const vote = (ticket: string, work: Work, actor: string, revision: string, sentiment: FeedbackSentiment, note?: string) =>
    store.db.prepare('INSERT OR REPLACE INTO workbench_ticket_feedback VALUES (?,?,?,?,?,?,?,?)')
      .run(ticket, work.project, actor, revision, work.agent, sentiment, note?.slice(0, 1000) ?? null,
        new Date().toISOString());
  const withdraw = (ticket: string, revision: string, actor: string) =>
    store.db.prepare('DELETE FROM workbench_ticket_feedback WHERE ticket=? AND revision=? AND actor=?').run(ticket, revision, actor);
  const list = (ticket: string, revision: string): FeedbackRow[] => store.db.prepare(
    'SELECT ticket, project, actor, revision, agent, sentiment, note, at FROM workbench_ticket_feedback WHERE ticket=? AND revision=? ORDER BY at DESC',
  ).all(ticket, revision).map(row => ({
    ticket: String(row.ticket), project: String(row.project), actor: String(row.actor), revision: String(row.revision),
    agent: String(row.agent), sentiment: row.sentiment as FeedbackSentiment, note: row.note ? String(row.note) : undefined,
    at: String(row.at),
  }));
  function cycle(project: string, day = new Date().toISOString().slice(0, 10)): FeedbackCycle | undefined {
    const row = store.db.prepare('SELECT value FROM workbench_feedback_cycle WHERE project=? AND day=?').get(project, day);
    return row ? JSON.parse(String(row.value)) : undefined;
  }

  // A daily decision stores a time window. Never copy free-form notes to a
  // project-wide summary. Re-resolve readable versions at display and action time.
  function reports(project: string, subject: string) {
    const row = store.db.prepare("SELECT value FROM workbench_feedback_cycle WHERE project=? AND json_extract(value,'$.subject')=?")
      .get(project, subject);
    if (!row) return [];
    const record: FeedbackCycle = JSON.parse(String(row.value));
    if (record.state !== 'considered' || key('feedback', project, record.day) !== subject) return [];
    const since = record.since ?? new Date(Date.parse(record.at) - 86400000).toISOString();
    return store.db.prepare(`SELECT ticket, revision, count(*) AS total FROM workbench_ticket_feedback
      WHERE project=? AND at>? AND at<=? AND sentiment='down' GROUP BY ticket,revision ORDER BY max(at) DESC`)
      .all(project, since, record.at).map(item => ({
        ticket: String(item.ticket), revision: String(item.revision), total: Number(item.total),
      }));
  }

  function consider(project: string, now: number): FeedbackCycle | undefined {
    const at = new Date(now).toISOString();
    const day = at.slice(0, 10);
    if (cycle(project, day)) return;
    const previous = store.db.prepare("SELECT json_extract(value,'$.at') AS at FROM workbench_feedback_cycle WHERE project=? ORDER BY day DESC LIMIT 1")
      .get(project);
    const since = previous ? String(previous.at) : new Date(now - 86400000).toISOString();
    const pending = store.db.prepare(
      "SELECT 1 FROM workbench_ticket_feedback WHERE project=? AND at>? AND at<=? AND sentiment='down' LIMIT 1",
    ).get(project, since, at);
    const record: FeedbackCycle = { day, state: pending ? 'considered' : 'quiet', at, since,
      ...(pending && { subject: key('feedback', project, day), summary: '有待核对的改进建议' }) };
    store.db.prepare('INSERT INTO workbench_feedback_cycle VALUES (?,?,?)').run(project, day, JSON.stringify(record));
    return record;
  }
  return { vote, withdraw, list, reports, consider };
}
