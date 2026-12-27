import { parseResult, type Rejected, type Result } from './execution/protocol.ts';
import { ZodError } from 'zod';
import { delegationAdvice } from './delegations.ts';
import type { ExecutionHub } from './execution/contract.ts';
import { WorkbenchError } from './errors.ts';
import { digest } from './knowledge.ts';
import type { ReceiptDraft, ReceiptJournal } from './receipt-journal.ts';

type Acknowledgement = { rejected: Rejected[] };

const receiptBlocks = {
  'delegation-rejected': '子任务未获准。请核对职责、委托层级及资料范围，调整分工后接续，或停止本单。',
  'receipt-invalid': '本轮回执格式不完整，已保留执行记录。请检查执行端的结果格式后接续。',
};

export function receiptAdvice(blocked: NonNullable<ReceiptDraft['blocked']>, issue?: ReceiptDraft['delegationIssue']) {
  return blocked === 'delegation-rejected' && issue && Object.hasOwn(delegationAdvice, issue)
    ? delegationAdvice[issue] : receiptBlocks[blocked];
}

/** Both runtimes accept "nothing" without requeueing. No rejected side effects may reach the scheduler. */
function normalize(draft: ReceiptDraft) {
  if (!draft.blocked) {
    try { parseResult(draft.outcome); return false; }
    catch (error) {
      if (!(error instanceof ZodError)) throw error;
      draft.blocked = draft.outcome.ask?.some(a => a.key === 'delegation-scope-review' && a.options?.length === 1)
        ? 'delegation-rejected' : 'receipt-invalid';
    }
  }
  const reason = receiptAdvice(draft.blocked, draft.delegationIssue);
  draft.outcome = parseResult({ outcome: 'nothing', summary: reason, usage: draft.usage });
  draft.rejected = [...(draft.rejected ?? []), { what: draft.blocked, reason }];
  return true;
}

/** Correlate the native acknowledgement with a durable Contractor draft for the same run and lease. */
export function executionReceipts(journal: ReceiptJournal, runtime: Pick<ExecutionHub, 'finish' | 'runLease'>,
  apply: (draft: ReceiptDraft, answer: Rejected[]) => void, stillAuthorized: (draft: ReceiptDraft) => boolean) {
  function acknowledged(draft: ReceiptDraft): Acknowledgement | undefined {
    const native = runtime.runLease(draft.run);
    if (native?.last_issued !== draft.issued) return;
    if (native.last_result !== digest(draft.outcome)) throw new Error('原生回执内容与待结算记录不一致');
    return { rejected: JSON.parse(native.last_answer ?? '[]') };
  }

  function complete(draft: ReceiptDraft, acknowledgement: Acknowledgement) {
    const rejected = [...acknowledgement.rejected, ...(draft.rejected ?? [])];
    apply(draft, rejected);
    return { rejected };
  }

  const recoveryErrors = new Set<number>();
  return {
    submit(draft: ReceiptDraft, token: string, result: Result) {
      if (runtime.runLease(draft.run)?.issued !== draft.issued) throw new Error('回执已不属于当前原生尝试');
      normalize(draft);
      journal.prepare(draft, token, result);
      return complete(draft, runtime.finish(draft.run, token, draft.outcome));
    },
    replay(run: number, token: string, result: Result) {
      const receipt = journal.replay(run, token);
      if (!receipt) return;
      if (receipt.requestHash !== digest(result)) throw new WorkbenchError('同一执行回执的内容已变化。', 409);
      const draft = receipt.draft;
      if (!draft) return { rejected: receipt.answer ?? [] };
      const prior = acknowledged(draft);
      if (prior) return complete(draft, prior);
      if (draft.outcome.outcome !== 'cancelled' && !stillAuthorized(draft)) {
        const reason = '回执重试时授权已变化';
        draft.blocked = undefined;
        draft.delegationIssue = undefined;
        draft.outcome = { outcome: 'cancelled', summary: reason, usage: draft.usage };
        journal.change(draft);
      } else if (!draft.blocked && normalize(draft)) journal.change(draft);
      return complete(draft, runtime.finish(run, token, draft.outcome));
    },
    recover() {
      for (const draft of journal.pending()) {
        try {
          const prior = acknowledged(draft);
          if (prior) complete(draft, prior);
          recoveryErrors.delete(draft.run);
        } catch (error) {
          if (!recoveryErrors.has(draft.run)) console.error('Contractor 待补写回执 #' + draft.run + '：', (error as Error).name);
          recoveryErrors.add(draft.run);
        }
      }
    },
  };
}
