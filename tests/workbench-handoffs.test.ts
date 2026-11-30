import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { openHandoffs } from '../src/workbench/handoffs.ts';

test('取消未启动执行时先结清预留，再结束原生尝试', () => {
  const db = new DatabaseSync(':memory:');
  const calls: string[] = [];
  try {
    const handoffs = openHandoffs({
      store: { db, tickets: {} as never, atomic: callback => callback() },
      engine: {} as never,
      hub: { finish: () => { calls.push('finish'); return { rejected: [] }; } } as never,
      devices: {} as never,
      knowledge: {} as never,
      octop: {} as never,
      receiptJournal: {} as never,
      delegations: {} as never,
      projectById: new Map(),
      agentById: new Map(),
    }, {
      workOf: () => undefined,
      settleUnstarted: () => { calls.push('settle'); },
    } as never);

    handoffs.cancelUnstarted({ run: 83, token: 'lease' } as never, 'ticket', '额度不足');
    assert.deepEqual(calls, ['settle', 'finish']);
  } finally {
    db.close();
  }
});
