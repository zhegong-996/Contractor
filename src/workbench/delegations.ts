import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { WorkbenchError } from './errors.ts';

// Only these explanations may reach other project members. Never include a private
// title, a proposed instruction, a native exception or the name of a hidden source.
export const delegationAdvice = {
  rule: '当前 Agent 没有委托这项职责的权限。可让它在原单内完成，或交给有权限的 Agent。',
  duplicate: '这项分工已有不同的请求。请先处理原建议，再决定是否需要新的子任务。',
  scope: '子任务需要的资料不在本轮授权范围内。请先核对主单资料，或缩小子任务范围。',
  restricted: '本轮资料仅允许原任务使用。请去掉受限资料，或请资料负责人核准子任务的读取范围。',
  stale: '分工所依据的资料已变更或失效。请核对现行资料后接续。',
  capacity: '本版子任务已达数量上限。请合并剩余分工，或在原单内完成。',
  depth: '已达项目允许的委托层级。请让当前 Agent 直接完成，或交回上一级处理。',
  invalid: '执行端提交的分工缺少有效的职责、标题或任务说明。请补全分工后接续。',
} as const;

export class DelegationDenied extends WorkbenchError {
  constructor(readonly issue: keyof typeof delegationAdvice) {
    super(delegationAdvice[issue], 409);
  }
}

export const delegationProposal = z.object({
  function: z.string().regex(/^[a-z][a-z0-9-]{0,47}$/),
  title: z.string().trim().min(1).max(100), request: z.string().trim().min(1).max(3000),
}).strict();
export type Delegation = { id: string; parent: string; version: number; run: number; attempt: number;
  agent: string; owner: string; requester: string; policy: string; sources: { id: string; revision: string; access?: string }[];
  proposal: z.infer<typeof delegationProposal>; state: 'proposed' | 'assigned' | 'completed' | 'dismissed';
  child?: string; decidedBy?: string; outcome?: string;
  result?: { version: number; revision: string; commit?: string }; resultEvent?: string; at: string };

/** Relationship ledger only. Super-agent owns child tickets, the active runtime owns execution. */
export class Delegations {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS workbench_delegation (
      id TEXT PRIMARY KEY, parent TEXT NOT NULL, value TEXT NOT NULL
    ); CREATE INDEX IF NOT EXISTS workbench_delegation_parent ON workbench_delegation(parent);`);
  }
  get(id: string): Delegation | undefined {
    const row = this.db.prepare('SELECT value FROM workbench_delegation WHERE id=?').get(id);
    return row && JSON.parse(String(row.value));
  }
  list(parent?: string): Delegation[] {
    const rows = parent ? this.db.prepare('SELECT value FROM workbench_delegation WHERE parent=?').all(parent)
      : this.db.prepare('SELECT value FROM workbench_delegation').all();
    return rows.map(row => JSON.parse(String(row.value)));
  }
  pending(parent: string, version: number) {
    return this.list(parent).some(row => row.version === version && (row.state === 'proposed' || row.state === 'assigned'));
  }
  save(row: Delegation) {
    this.db.prepare('INSERT INTO workbench_delegation VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value')
      .run(row.id, row.parent, JSON.stringify(row));
  }
}
