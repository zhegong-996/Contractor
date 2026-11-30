import { execFile } from 'node:child_process';
import { open, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export type IngressProbe = {
  ok: boolean;
  status: number;
  elapsedMs: number;
  error?: string;
};

export type PublicIngressWatchdogOptions = {
  publicUrl: string;
  localUrl: string;
  tunnelLabel: string;
  stateFile?: string;
  attempts?: number;
  retryMs?: number;
  timeoutMs?: number;
  recoveryTimeoutMs?: number;
  restartCommand?: string;
  checkPublic?: () => Promise<IngressProbe>;
  checkLocal?: () => Promise<IngressProbe>;
  restart?: () => Promise<string>;
  record?: (entry: Record<string, unknown>) => Promise<void>;
  sleep?: (ms: number) => Promise<unknown>;
  now?: () => number;
  lock?: boolean;
};

export class PublicIngressWatchdogError extends Error {
  constructor(message: string, readonly evidence: Record<string, unknown>) {
    super(message);
    this.name = 'PublicIngressWatchdogError';
  }
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function positiveInteger(value: number, fallback: number, name: string) {
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} 必须是非负数`);
  return Math.round(Number.isFinite(value) ? value : fallback);
}

function requiredHttpUrl(value: string, name: string) {
  const parsed = new URL(value);
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname)
    throw new Error(`${name} 必须是完整的 HTTP(S) 地址`);
  return parsed.toString();
}

function publicResult(result: IngressProbe): IngressProbe {
  return { ok: result.ok, status: result.status, elapsedMs: result.elapsedMs, ...(result.error && { error: result.error }) };
}

export async function probeUrl(
  url: string,
  accept: (response: Response, body: string) => boolean,
  timeoutMs: number,
  label: string,
): Promise<IngressProbe> {
  const started = performance.now();
  try {
    const response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'cache-control': 'no-cache', 'user-agent': `contractor-public-ingress/${label}` },
    });
    const body = await response.text();
    return {
      ok: response.status === 200 && accept(response, body),
      status: response.status,
      elapsedMs: Math.round(performance.now() - started),
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      elapsedMs: Math.round(performance.now() - started),
      error: String(error),
    };
  }
}

function pidAlive(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function acquireLock(lockFile: string) {
  await mkdir(path.dirname(lockFile), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await open(lockFile, 'wx', 0o600);
      await handle.writeFile(JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
      await handle.close();
      return async () => unlink(lockFile).catch(() => undefined);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const existing = await readFile(lockFile, 'utf8').catch(() => '');
      let pid = 0;
      try { pid = Number(JSON.parse(existing).pid); } catch {}
      if (pidAlive(pid)) throw new Error(`公网入口巡检已在运行（pid ${pid}）`);
      await unlink(lockFile).catch(() => undefined);
    }
  }
  throw new Error('无法取得公网入口巡检锁');
}

function stateRecorder(stateFile: string) {
  return async (value: Record<string, unknown>) => {
    await mkdir(path.dirname(stateFile), { recursive: true, mode: 0o700 });
    let history: Record<string, unknown>[] = [];
    try { history = JSON.parse(await readFile(stateFile, 'utf8')).history ?? []; } catch {}
    const record = { at: new Date().toISOString(), ...value };
    const next = stateFile + '.new';
    await writeFile(next, JSON.stringify({
      ...record,
      history: [record, ...history].slice(0, 20),
    }, null, 2) + '\n', { mode: 0o600 });
    await rename(next, stateFile);
  };
}

async function restartDefault(label: string, command?: string) {
  if (command) {
    await exec('/bin/zsh', ['-lc', command], { timeout: 20_000 });
    return command;
  }
  if (typeof process.getuid !== 'function') throw new Error('当前系统不支持 launchctl 用户域');
  const target = `gui/${process.getuid()}/${label}`;
  await exec('/bin/launchctl', ['kickstart', '-k', target], { timeout: 20_000 });
  return `launchctl kickstart -k ${target}`;
}

export async function runPublicIngressWatchdog(options: PublicIngressWatchdogOptions) {
  const publicUrl = requiredHttpUrl(options.publicUrl, 'CONTRACTOR_PUBLIC_URL');
  const localUrl = requiredHttpUrl(options.localUrl, 'CONTRACTOR_LOCAL_HEALTH');
  if (!options.tunnelLabel.trim()) throw new Error('CONTRACTOR_TUNNEL_LABEL 不能为空');
  const attempts = positiveInteger(options.attempts ?? 3, 3, 'attempts');
  const retryMs = positiveInteger(options.retryMs ?? 5_000, 5_000, 'retryMs');
  const timeoutMs = positiveInteger(options.timeoutMs ?? 8_000, 8_000, 'timeoutMs');
  const recoveryTimeoutMs = positiveInteger(options.recoveryTimeoutMs ?? 35_000, 35_000, 'recoveryTimeoutMs');
  const sleep = options.sleep ?? wait;
  const now = options.now ?? Date.now;
  const record = options.record ?? (options.stateFile ? stateRecorder(options.stateFile) : undefined);
  if (!record) throw new Error('必须提供 stateFile 或 record');
  const release = options.lock === false ? async () => undefined
    : await acquireLock((options.stateFile ?? path.join(os.homedir(), '.contractor', 'public-ingress-watchdog.json')) + '.lock');

  try {
    const checkPublic = options.checkPublic ?? (() => probeUrl(publicUrl, (response, body) =>
      !!response.headers.get('content-type')?.includes('text/html') && body.includes('<title>Contractor'), timeoutMs, 'public'));
    const checkLocal = options.checkLocal ?? (() => probeUrl(localUrl, (_response, body) => {
      try { return JSON.parse(body).ready === true; } catch { return false; }
    }, timeoutMs, 'local'));

    const failures: IngressProbe[] = [];
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const result = publicResult(await checkPublic());
      if (result.ok) {
        const evidence = { state: 'ready' as const, publicUrl, latencyMs: result.elapsedMs, attemptsUsed: attempt };
        await record(evidence);
        return evidence;
      }
      failures.push(result);
      if (attempt < attempts) await sleep(retryMs);
    }

    const local = publicResult(await checkLocal());
    if (!local.ok) {
      const evidence = {
        state: 'blocked-local-unready' as const,
        publicUrl,
        localUrl,
        failures,
        local,
      };
      await record(evidence);
      throw new PublicIngressWatchdogError('本机工作台尚未就绪，不重启公网隧道', evidence);
    }

    let restart: string;
    try {
      restart = options.restart
        ? await options.restart()
        : await restartDefault(options.tunnelLabel, options.restartCommand);
    } catch (error) {
      const evidence = {
        state: 'restart-failed' as const,
        publicUrl,
        localUrl,
        failures,
        local,
        restartError: String(error),
      };
      await record(evidence);
      throw new PublicIngressWatchdogError('固定公网隧道重启失败', evidence);
    }

    const deadline = now() + recoveryTimeoutMs;
    do {
      await sleep(Math.min(1_000, Math.max(1, recoveryTimeoutMs)));
      const recovered = publicResult(await checkPublic());
      if (recovered.ok) {
        const evidence = {
          state: 'recovered' as const,
          publicUrl,
          latencyMs: recovered.elapsedMs,
          failures,
          local,
          restart,
        };
        await record(evidence);
        return evidence;
      }
    } while (now() < deadline);

    const evidence = {
      state: 'recovery-timeout' as const,
      publicUrl,
      localUrl,
      failures,
      local,
      restart,
    };
    await record(evidence);
    throw new PublicIngressWatchdogError('固定公网隧道重启后仍未恢复', evidence);
  } finally {
    await release();
  }
}
