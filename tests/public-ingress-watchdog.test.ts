import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  PublicIngressWatchdogError,
  runPublicIngressWatchdog,
  type IngressProbe,
} from '../src/workbench/public-ingress-watchdog.ts';

const ok = (elapsedMs = 250): IngressProbe => ({ ok: true, status: 200, elapsedMs });
const failed = (): IngressProbe => ({ ok: false, status: 0, elapsedMs: 8_000, error: 'TimeoutError' });

const base = {
  publicUrl: 'https://collab.example.com/',
  localUrl: 'http://127.0.0.1:4280/health',
  tunnelLabel: 'cn.example.tunnel',
  attempts: 3,
  retryMs: 0,
  timeoutMs: 1,
  recoveryTimeoutMs: 1,
  sleep: async () => undefined,
  lock: false,
};

test('公网首次成功时只记录 ready，不重启隧道', async () => {
  const records: Record<string, unknown>[] = [];
  let restarted = 0;
  const result = await runPublicIngressWatchdog({
    ...base,
    checkPublic: async () => ok(420),
    checkLocal: async () => ok(),
    restart: async () => { restarted += 1; return 'restart'; },
    record: async entry => { records.push(entry); },
  });
  assert.deepEqual(result, { state: 'ready', publicUrl: base.publicUrl, latencyMs: 420, attemptsUsed: 1 });
  assert.equal(restarted, 0);
  assert.equal(records.length, 1);
});

test('公网连续超时且本机健康时只重启固定隧道并等待恢复', async () => {
  const records: Record<string, unknown>[] = [];
  const publicResults = [failed(), failed(), failed(), ok(610)];
  let restarted = 0;
  const result = await runPublicIngressWatchdog({
    ...base,
    checkPublic: async () => publicResults.shift() ?? failed(),
    checkLocal: async () => ok(12),
    restart: async () => { restarted += 1; return 'launchctl kickstart -k gui/501/cn.example.tunnel'; },
    record: async entry => { records.push(entry); },
  });
  assert.equal(result.state, 'recovered');
  assert.equal(result.latencyMs, 610);
  assert.equal(restarted, 1);
  assert.equal(records.at(-1)?.state, 'recovered');
});

test('本机工作台未就绪时不重启公网隧道', async () => {
  let restarted = 0;
  await assert.rejects(runPublicIngressWatchdog({
    ...base,
    checkPublic: async () => failed(),
    checkLocal: async () => ({ ok: false, status: 503, elapsedMs: 4, error: 'not ready' }),
    restart: async () => { restarted += 1; return 'restart'; },
    record: async () => undefined,
  }), (error: unknown) => error instanceof PublicIngressWatchdogError
    && error.evidence.state === 'blocked-local-unready');
  assert.equal(restarted, 0);
});

test('状态文件保留最近 20 次结果并使用私有权限', async t => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'contractor-watchdog-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const stateFile = path.join(folder, 'state.json');
  for (let attempt = 0; attempt < 22; attempt += 1) {
    await runPublicIngressWatchdog({
      ...base,
      stateFile,
      checkPublic: async () => ok(attempt),
      checkLocal: async () => ok(),
      restart: async () => 'unused',
    });
  }
  const state = JSON.parse(await readFile(stateFile, 'utf8'));
  assert.equal(state.history.length, 20);
  assert.equal(state.latencyMs, 21);
});
