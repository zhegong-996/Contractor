import type { DatabaseSync } from 'node:sqlite';
import { key } from '../../upstream/superagent/src/core/index.ts';
import type { Work } from './work-types.ts';
import type { DeliveryTemplate } from './delivery-template.ts';
import type { FailedCase, ProductVerificationState } from './product-verification.ts';
import type { WorkApprovals } from './approvals.ts';
import type { DeliveryStages } from './delivery-stages.ts';

// Unlike a result revision, this also changes when the same result is
// accepted, reassigned (including a round trip), or backed by a new commit.
// A matching value does not confer any permissions.
export function reviewStamp(id: string, work: Work, revision: string) {
  const version = work.version ?? 1;
  const owner = work.acceptanceAssignee?.version === version ? work.acceptanceAssignee : undefined;
  return key('review', id, String(version), revision, owner?.member ?? work.requester, owner?.at ?? '',
    work.accepted?.at ?? '', work.delivery?.headSha ?? '');
}

// A review snapshot complements the native Ticket/Assignment; it never schedules execution.
// Reviews are append-only and tied to an exact deliverable.
export type Review = {
  version: number; revision: string; kind: 'accepted' | 'rejected' | 'continued' | 'withdrawn' | 'rechecked'; actor: string; at: string;
  reason?: string; commit?: string; delivery?: unknown; template?: DeliveryTemplate;
  approvals?: WorkApprovals;
  failedCase?: FailedCase; product?: ProductVerificationState; stages?: DeliveryStages; topic?: string;
};
export class Iterations {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS workbench_review (
      ticket TEXT NOT NULL, revision TEXT NOT NULL, kind TEXT NOT NULL, value TEXT NOT NULL,
      PRIMARY KEY(ticket,revision,kind)
    );`);
  }
  get(ticket: string, revision: string, kind: Review['kind']): (Review & { requestKey?: string }) | undefined {
    const row = this.db.prepare('SELECT value FROM workbench_review WHERE ticket=? AND revision=? AND kind=?').get(ticket, revision, kind);
    return row && JSON.parse(String(row.value));
  }
  record(ticket: string, review: Review, requestKey?: string) {
    this.db.prepare('INSERT OR IGNORE INTO workbench_review VALUES (?,?,?,?)')
      .run(ticket, review.revision, review.kind, JSON.stringify({ ...review, requestKey }));
  }
  list(ticket: string): Review[] {
    return this.db.prepare('SELECT value FROM workbench_review WHERE ticket=? ORDER BY rowid').all(ticket)
      .map(row => {
        const { requestKey: _requestKey, ...review } = JSON.parse(String(row.value));
        return review as Review;
      });
  }
}
