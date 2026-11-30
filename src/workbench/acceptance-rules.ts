import type { ProductVerificationState } from './product-verification.ts';

type Check = ProductVerificationState['cases'][number];
export const acceptanceCaseKey = (check: Pick<Check, 'kind' | 'id'>) => check.kind + ':' + check.id;

export function acceptanceRules(
  baseline: { revision: string; version: number; cases: Check[] },
  successor?: { revision: string; version: number; cases: Check[] },
) {
  const latest = new Map(successor?.cases.map(check => [acceptanceCaseKey(check), check]));
  const taskCases = successor?.cases.filter(check => check.kind === 'manual' && check.id.startsWith('task-')) ?? [];
  const evidence = (check: Check) => check.kind === 'browser' ? check.detail : check.result?.note;
  // Compare each case's evidence, not the timestamp, overall CI run or commit of the report.
  return baseline.cases.map(check => {
    const key = acceptanceCaseKey(check);
    // Task-local manual case IDs are created from position in each version.
    // Prefer a unique title when the author reorders those checks.
    const titled = taskCases.filter(candidate => candidate.title === check.title);
    const sameKey = latest.get(key);
    const next = check.kind === 'manual' && check.id.startsWith('task-')
      ? titled.length === 1 ? titled[0] : sameKey?.title === check.title ? sameKey : undefined
      : sameKey;
    const changed = successor && (!next || next.title !== check.title || next.expectation !== check.expectation
      || next.state !== check.state || evidence(next) !== evidence(check));
    return {
      key, title: check.title, expectation: check.expectation, evidence: evidence(check),
      source: { revision: baseline.revision, version: baseline.version },
      ...(changed && { update: { revision: successor.revision, version: successor.version,
        ...(next && { key: acceptanceCaseKey(next), title: next.title, expectation: next.expectation, evidence: evidence(next) }) } }),
    };
  });
}
