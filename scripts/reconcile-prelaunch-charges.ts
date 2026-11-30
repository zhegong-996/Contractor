import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { reconcilePrelaunchRuns, type PrelaunchAttempt } from '../src/workbench/prelaunch-reconciliation.ts';

function usage() {
  return '用法：node --import tsx scripts/reconcile-prelaunch-charges.ts <运行目录> <证据目录> <run:attempt,...> [--apply]';
}

function parseAttempts(value: string): PrelaunchAttempt[] {
  return value.split(',').map(item => {
    const match = /^([1-9][0-9]*):([1-9][0-9]*)$/.exec(item);
    if (!match) throw new Error('运行和尝试须使用 run:attempt 格式');
    return { run: Number(match[1]), attempt: Number(match[2]) };
  });
}

async function checksum(file: string) {
  return createHash('sha256').update(await readFile(file)).digest('hex');
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const positional = args.filter(value => value !== '--apply');
  if (positional.length !== 3 || args.filter(value => value === '--apply').length > 1) throw new Error(usage());
  const [stateDirectory, evidenceDirectory, selection] = positional;
  if (!path.isAbsolute(stateDirectory) || !path.isAbsolute(evidenceDirectory))
    throw new Error('运行目录和证据目录必须是绝对路径');
  const attempts = parseAttempts(selection);
  await mkdir(evidenceDirectory, { recursive: false, mode: 0o700 });

  const hubFile = path.join(stateDirectory, 'dispatch', 'hub.sqlite');
  const ledgerFile = path.join(stateDirectory, 'orchestrator.sqlite');
  const hubBackup = path.join(evidenceDirectory, 'dispatch-hub.before.sqlite');
  const ledgerBackup = path.join(evidenceDirectory, 'orchestrator.before.sqlite');
  const hub = new DatabaseSync(hubFile, { readOnly: true });
  const ledger = new DatabaseSync(ledgerFile);
  try {
    ledger.exec('PRAGMA busy_timeout=5000');
    await backup(hub, hubBackup);
    await backup(ledger, ledgerBackup);
    const preview = reconcilePrelaunchRuns(hub, ledger, attempts);
    const evidenceFile = path.join(evidenceDirectory, 'prelaunch-reconciliation.json');
    const base = {
      at: new Date().toISOString(),
      stateDirectory,
      attempts,
      databaseBackups: await Promise.all([hubBackup, ledgerBackup].map(async file => ({
        file: path.relative(evidenceDirectory, file),
        sha256: await checksum(file),
      }))),
      preview,
    };
    await writeFile(evidenceFile, JSON.stringify(base, null, 2) + '\n', { mode: 0o600 });
    if (!apply) {
      console.log(JSON.stringify({ state: preview.state, evidenceFile, evidenceCount: preview.evidence.length }));
      return;
    }
    const applied = reconcilePrelaunchRuns(hub, ledger, attempts, { apply: true });
    const verified = reconcilePrelaunchRuns(hub, ledger, attempts);
    if (verified.state !== 'already-reconciled') throw new Error('修账后复核未达到 not-launched 状态');
    await writeFile(evidenceFile, JSON.stringify({ ...base, applied, verified }, null, 2) + '\n', { mode: 0o600 });
    console.log(JSON.stringify({ state: applied.state, evidenceFile, evidenceCount: applied.evidence.length }));
  } finally {
    hub.close();
    ledger.close();
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
