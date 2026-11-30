import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { reconcilePrelaunchRuns } from '../src/workbench/prelaunch-reconciliation.ts';

function databases() {
  const hub = new DatabaseSync(':memory:');
  const ledger = new DatabaseSync(':memory:');
  hub.exec('CREATE TABLE runs(id INTEGER PRIMARY KEY,lane TEXT NOT NULL,state TEXT NOT NULL,summary TEXT)');
  ledger.exec(`
    CREATE TABLE workbench_receipt_journal(run INTEGER,attempt INTEGER,draft TEXT,answer TEXT);
    CREATE TABLE workbench_run_result(run INTEGER,attempt INTEGER,body TEXT);
    CREATE TABLE workbench_budget_charge(run INTEGER,attempt INTEGER,ticket TEXT,settled INTEGER,outcome TEXT,tokens INTEGER,amount REAL);
    CREATE TABLE workbench_point_charge(run INTEGER,attempt INTEGER,reserved INTEGER,billed INTEGER,tokens INTEGER,state TEXT);
    CREATE TABLE workbench_usage_receipt(run INTEGER,attempt INTEGER,value TEXT);
    CREATE TABLE workbench_ticket(id TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE workbench_audit(id INTEGER PRIMARY KEY,at TEXT,ticket TEXT,kind TEXT,value TEXT);
  `);
  return { hub, ledger };
}

function fixture(hub: DatabaseSync, ledger: DatabaseSync, run = 83) {
  const ticket = `ticket-${run}`;
  hub.prepare('INSERT INTO runs VALUES (?,?,?,?)').run(run, ticket, 'cancelled', 'Codex 账号额度已用尽');
  ledger.prepare('INSERT INTO workbench_receipt_journal VALUES (?,?,?,?)').run(run, 1, null, '[]');
  ledger.prepare('INSERT INTO workbench_budget_charge VALUES (?,?,?,?,?,?,?)').run(run, 1, ticket, 1, 'failed', null, null);
  ledger.prepare('INSERT INTO workbench_point_charge VALUES (?,?,?,?,?,?)').run(run, 1, 15000, null, null, 'unreported');
  ledger.prepare('INSERT INTO workbench_ticket VALUES (?,?)').run(ticket,
    JSON.stringify({ project: 'store-dual', executionBlock: { kind: 'quota', run } }));
  ledger.prepare('INSERT INTO workbench_usage_receipt VALUES (?,?,?)').run(run, 1, JSON.stringify({
    run, attempt: 1, project: 'store-dual', outcome: 'failed',
    billing: { status: 'unreported', amount: null, currency: 'USD', source: 'native-cli' },
  }));
  return ticket;
}

test('仅结清有额度阻塞、完整空回执且无模型成果的明确运行', () => {
  const { hub, ledger } = databases();
  try {
    const ticket = fixture(hub, ledger);
    assert.equal(reconcilePrelaunchRuns(hub, ledger, [{ run: 83, attempt: 1 }]).state, 'ready');
    assert.equal(reconcilePrelaunchRuns(hub, ledger, [{ run: 83, attempt: 1 }], { apply: true }).state, 'applied');
    assert.equal(reconcilePrelaunchRuns(hub, ledger, [{ run: 83, attempt: 1 }]).state, 'already-reconciled');
    assert.deepEqual(
      { ...ledger.prepare('SELECT state,reserved,billed,tokens FROM workbench_point_charge WHERE run=83').get() },
      { state: 'not-launched', reserved: 0, billed: 0, tokens: 0 },
    );
    assert.deepEqual(
      { ...ledger.prepare('SELECT outcome,tokens,amount FROM workbench_budget_charge WHERE run=83').get() },
      { outcome: 'cancelled', tokens: 0, amount: 0 },
    );
    const usage = JSON.parse(String((ledger.prepare('SELECT value FROM workbench_usage_receipt WHERE run=83').get() as { value: string }).value));
    assert.equal(usage.billing.status, 'not-launched');
    assert.equal(usage.notLaunched, true);
    const audit = ledger.prepare("SELECT ticket,kind FROM workbench_audit WHERE kind='run.prelaunch-reconciled'").get();
    assert.deepEqual({ ...audit }, { ticket, kind: 'run.prelaunch-reconciled' });
  } finally {
    hub.close();
    ledger.close();
  }
});

test('已有模型成果或其他计费状态时拒绝修账且不写审计', () => {
  const { hub, ledger } = databases();
  try {
    fixture(hub, ledger, 84);
    ledger.prepare('INSERT INTO workbench_run_result VALUES (?,?,?)').run(84, 1, '已生成正文');
    assert.throws(() => reconcilePrelaunchRuns(hub, ledger, [{ run: 84, attempt: 1 }], { apply: true }), /成果正文/);
    assert.equal(ledger.prepare('SELECT state FROM workbench_point_charge WHERE run=84').get()?.state, 'unreported');
    assert.equal(ledger.prepare('SELECT COUNT(*) n FROM workbench_audit').get()?.n, 0);
  } finally {
    hub.close();
    ledger.close();
  }
});
