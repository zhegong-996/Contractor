import type { Knowledge, RecallHit } from './api.ts';

// Use the live, unfiltered catalog. Recent activity is capped, and a directory
// hint for a restricted item is not permission to display its contents.
export function recallScope(entries: readonly Knowledge[]) {
  const scope: Record<string, { revision: string; pinned: boolean }> = {};
  for (const entry of entries) {
    if ('body' in entry && entry.visibility === 'project' && entry.state === 'published' && !entry.retirement)
      scope[entry.id] = { revision: entry.revision, pinned: entry.pinned };
  }
  return scope;
}

export function currentRecall(scope: ReturnType<typeof recallScope>, hit: Pick<RecallHit, 'id' | 'revision' | 'pinned'>) {
  const active = scope[hit.id];
  return !!active && active.revision === hit.revision && active.pinned === hit.pinned;
}

// A background refresh must never lend a new revision to an old draft or
// confirmation. This also treats unversioned drafts from an older UI as stale.
export function sameKnowledgeVersion(opened: string | undefined, current: string) {
  return !!opened && opened === current;
}
