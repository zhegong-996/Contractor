import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { WorkbenchError } from './errors.ts';

const action = z.enum(['dispatch', 'priority', 'publish', 'link']);
export type ProjectAction = z.infer<typeof action>;
export const actionEdit = z.object({ revision: z.number().int().nonnegative(),
  restricted: z.array(action).max(action.options.length).refine(ids => new Set(ids).size === ids.length) }).strict();

// The policy can only remove collaborator rights. The normal object and membership checks still apply.
export class ProjectActions {
  constructor(private db: DatabaseSync) {
    db.exec('CREATE TABLE IF NOT EXISTS workbench_project_actions(project TEXT PRIMARY KEY, revision INTEGER NOT NULL, restricted TEXT NOT NULL)');
  }
  get(id: string) {
    const row = this.db.prepare('SELECT * FROM workbench_project_actions WHERE project=?').get(id);
    return { revision: Number(row?.revision ?? 0), restricted: row ? z.array(action).parse(JSON.parse(String(row.restricted))) : [] };
  }
  change(id: string, edit: z.infer<typeof actionEdit>) {
    const { revision, restricted } = actionEdit.parse(edit);
    const current = this.get(id);
    if (current.revision !== revision) throw new WorkbenchError('权限已变化，请刷新后再调整。', 409);
    this.db.prepare('INSERT OR REPLACE INTO workbench_project_actions VALUES(?,?,?)').run(id, revision + 1, JSON.stringify(restricted));
    return this.get(id);
  }
}
