import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PublicIngressWatchdogError, runPublicIngressWatchdog } from '../src/workbench/public-ingress-watchdog.ts';

function integer(name: string, fallback: number) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${name} 必须是非负整数`);
  return value;
}

async function main() {
  const publicUrl = process.argv[2] ?? process.env.CONTRACTOR_PUBLIC_URL;
  const localUrl = process.argv[3] ?? process.env.CONTRACTOR_LOCAL_HEALTH;
  const tunnelLabel = process.argv[4] ?? process.env.CONTRACTOR_TUNNEL_LABEL;
  if (!publicUrl || !localUrl || !tunnelLabel) {
    throw new Error('用法：public-ingress-watchdog <公网地址> <本机健康地址> <launchd 标签>');
  }
  const stateFile = process.env.CONTRACTOR_WATCHDOG_STATE
    ?? path.join(os.homedir(), '.contractor', 'runtime', 'public-ingress-watchdog.json');
  const result = await runPublicIngressWatchdog({
    publicUrl,
    localUrl,
    tunnelLabel,
    stateFile,
    attempts: integer('CONTRACTOR_WATCHDOG_ATTEMPTS', 3),
    retryMs: integer('CONTRACTOR_WATCHDOG_RETRY_MS', 5_000),
    timeoutMs: integer('CONTRACTOR_WATCHDOG_TIMEOUT_MS', 8_000),
    recoveryTimeoutMs: integer('CONTRACTOR_WATCHDOG_RECOVERY_MS', 35_000),
    restartCommand: process.env.CONTRACTOR_WATCHDOG_RESTART_CMD,
  });
  console.log(JSON.stringify(result));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => {
    const evidence = error instanceof PublicIngressWatchdogError ? error.evidence : { state: 'error', error: String(error) };
    console.error(JSON.stringify(evidence));
    process.exitCode = 1;
  });
}
