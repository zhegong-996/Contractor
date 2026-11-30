import type { DatabaseSync } from 'node:sqlite';

export type PrelaunchAttempt = { run: number; attempt: number };

type NativeRow = { id: number; lane: string; state: string; summary: string | null };
type ReceiptRow = { draft: string | null; answer: string | null };
type BudgetRow = {
  run: number; attempt: number; ticket: string | null; settled: number | null; outcome: string | null;
  tokens: number | null; amount: number | null;
};
type PointRow = {
  run: number; attempt: number; reserved: number; billed: number | null; tokens: number | null; state: string;
};
type TicketRow = { id: string; value: string };
type UsageRow = { value: string };

export type PrelaunchEvidence = {
  run: number;
  attempt: number;
  ticket: string;
  lane: string;
  summary: string;
  before: {
    receipt: ReceiptRow;
    budget: BudgetRow;
    points: PointRow;
    usage?: Record<string, unknown>;
  };
};

export type PrelaunchReconciliation = {
  state: 'ready' | 'applied' | 'already-reconciled';
  candidates: PrelaunchAttempt[];
  evidence: PrelaunchEvidence[];
};

const quotaFailure = /额度|配额|积分.*(?:用完|用尽|不足|预留)/;

function validAttempt(value: PrelaunchAttempt) {
  return Number.isSafeInteger(value.run) && value.run > 0 && Number.isSafeInteger(value.attempt) && value.attempt > 0;
}

function parse<T>(value: string): T {
  return JSON.parse(value) as T;
}

function inspect(hub: DatabaseSync, ledger: DatabaseSync, candidate: PrelaunchAttempt) {
  if (!validAttempt(candidate)) throw new Error('运行和尝试编号必须为正整数');
  const native = hub.prepare('SELECT id,lane,state,summary FROM runs WHERE id=?').get(candidate.run) as NativeRow | undefined;
  if (!native) throw new Error(`执行 ${candidate.run} 不存在`);
  if (native.state !== 'cancelled') throw new Error(`执行 ${candidate.run} 当前不是已取消状态`);
  if (!native.summary || !quotaFailure.test(native.summary))
    throw new Error(`执行 ${candidate.run} 的停止原因不是可核对的账号或积分额度失败`);

  const receipt = ledger.prepare('SELECT draft,answer FROM workbench_receipt_journal WHERE run=? AND attempt=?')
    .get(candidate.run, candidate.attempt) as ReceiptRow | undefined;
  if (!receipt || receipt.draft !== null || receipt.answer === null)
    throw new Error(`执行 ${candidate.run}/${candidate.attempt} 仍有未结回执，不能修账`);

  const result = ledger.prepare('SELECT 1 FROM workbench_run_result WHERE run=? AND attempt=?')
    .get(candidate.run, candidate.attempt);
  if (result) throw new Error(`执行 ${candidate.run}/${candidate.attempt} 已有模型成果正文，不能按未启动修账`);

  const budget = ledger.prepare(`SELECT run,attempt,ticket,settled,outcome,tokens,amount
    FROM workbench_budget_charge WHERE run=? AND attempt=?`).get(candidate.run, candidate.attempt) as BudgetRow | undefined;
  if (!budget?.ticket) throw new Error(`执行 ${candidate.run}/${candidate.attempt} 缺少关联工单的调用账`);

  const ticket = ledger.prepare('SELECT id,value FROM workbench_ticket WHERE id=?').get(budget.ticket) as TicketRow | undefined;
  if (!ticket) throw new Error(`执行 ${candidate.run}/${candidate.attempt} 缺少工作台工单`);
  const work = parse<{ executionBlock?: { kind?: string; run?: number } }>(ticket.value);
  if (work.executionBlock?.kind !== 'quota' || work.executionBlock.run !== candidate.run)
    throw new Error(`执行 ${candidate.run}/${candidate.attempt} 不是当前工单的额度阻塞`);

  const points = ledger.prepare('SELECT run,attempt,reserved,billed,tokens,state FROM workbench_point_charge WHERE run=? AND attempt=?')
    .get(candidate.run, candidate.attempt) as PointRow | undefined;
  if (!points) throw new Error(`执行 ${candidate.run}/${candidate.attempt} 缺少积分账`);
  const usageRow = ledger.prepare('SELECT value FROM workbench_usage_receipt WHERE run=? AND attempt=?')
    .get(candidate.run, candidate.attempt) as UsageRow | undefined;
  const usage = usageRow ? parse<Record<string, unknown>>(usageRow.value) : undefined;

  const already = budget.outcome === 'cancelled' && budget.tokens === 0 && budget.amount === 0
    && points.state === 'not-launched' && points.reserved === 0 && points.billed === 0 && points.tokens === 0
    && usage?.notLaunched === true && (usage.billing as { status?: string } | undefined)?.status === 'not-launched';
  if (!already) {
    if (budget.settled === null || budget.outcome !== 'failed' || budget.tokens !== null || budget.amount !== null)
      throw new Error(`执行 ${candidate.run}/${candidate.attempt} 的调用账不是尚未结算的失败预留`);
    if (points.state !== 'unreported' && points.state !== 'partial')
      throw new Error(`执行 ${candidate.run}/${candidate.attempt} 的积分账已经产生其他计费状态`);
    if (points.billed !== null || points.tokens !== null)
      throw new Error(`执行 ${candidate.run}/${candidate.attempt} 已记录模型用量，不能按未启动修账`);
    const billing = usage?.billing as { status?: string; amount?: number | null } | undefined;
    if (usage && (billing?.status !== 'unreported' || billing.amount !== null))
      throw new Error(`执行 ${candidate.run}/${candidate.attempt} 已记录其他用量凭证`);
  }

  return {
    already,
    evidence: {
      run: candidate.run,
      attempt: candidate.attempt,
      ticket: budget.ticket,
      lane: native.lane,
      summary: native.summary,
      before: { receipt, budget, points, ...(usage && { usage }) },
    } satisfies PrelaunchEvidence,
  };
}

/**
 * Repairs only explicitly selected attempts that have a quota cancellation, a completed
 * receipt, no model result body and no metered provider usage.
 */
export function reconcilePrelaunchRuns(
  hub: DatabaseSync,
  ledger: DatabaseSync,
  candidates: PrelaunchAttempt[],
  options: { apply?: boolean; now?: Date } = {},
): PrelaunchReconciliation {
  if (!candidates.length) throw new Error('至少指定一次运行');
  if (new Set(candidates.map(item => item.run + '/' + item.attempt)).size !== candidates.length)
    throw new Error('运行和尝试编号不能重复');
  const records = candidates.map(candidate => inspect(hub, ledger, candidate));
  if (records.every(record => record.already))
    return { state: 'already-reconciled', candidates, evidence: records.map(record => record.evidence) };

  const pending = records.filter(record => !record.already);
  if (!options.apply)
    return { state: 'ready', candidates, evidence: pending.map(record => record.evidence) };

  const at = (options.now ?? new Date()).toISOString();
  ledger.exec('BEGIN IMMEDIATE');
  try {
    for (const { evidence } of pending) {
      ledger.prepare(`UPDATE workbench_budget_charge
        SET outcome='cancelled',tokens=0,amount=0 WHERE run=? AND attempt=?`).run(evidence.run, evidence.attempt);
      ledger.prepare(`UPDATE workbench_point_charge
        SET state='not-launched',reserved=0,billed=0,tokens=0 WHERE run=? AND attempt=?`).run(evidence.run, evidence.attempt);
      if (evidence.before.usage) {
        const value = {
          ...evidence.before.usage,
          outcome: 'cancelled',
          notLaunched: true,
          usage: undefined,
          usageCoverage: undefined,
          billing: { status: 'not-launched', amount: 0, currency: 'USD', source: 'contractor-reconciliation' },
        };
        ledger.prepare('UPDATE workbench_usage_receipt SET value=? WHERE run=? AND attempt=?')
          .run(JSON.stringify(value), evidence.run, evidence.attempt);
      }
      ledger.prepare('INSERT INTO workbench_audit(at,ticket,kind,value) VALUES (?,?,?,?)').run(
        at,
        evidence.ticket,
        'run.prelaunch-reconciled',
        JSON.stringify({
          run: evidence.run,
          attempt: evidence.attempt,
          reason: evidence.summary,
          before: evidence.before,
        }),
      );
    }
    ledger.exec('COMMIT');
  } catch (error) {
    ledger.exec('ROLLBACK');
    throw error;
  }
  return { state: 'applied', candidates, evidence: pending.map(record => record.evidence) };
}
