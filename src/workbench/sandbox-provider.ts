import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const name = '@anthropic-ai/sandbox-runtime';
const version = '0.0.83';
const zodVersion = '4.6.7';

export class SandboxProviderError extends Error {}

let probe: { at: number; ok: boolean } | undefined;

/** Installing bwrap is insufficient on hosts that disallow network namespaces. Never probe with customer data. */
export function verifyLinuxIsolation() {
  if (process.platform !== 'linux') return;
  if (!probe || Date.now() - probe.at >= (probe.ok ? 60_000 : 10_000)) {
    const check = spawnSync('bwrap', ['--unshare-user', '--unshare-net', '--ro-bind', '/usr', '/usr',
      '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64', '--', '/usr/bin/true'],
      { env: { PATH: '/usr/bin:/bin' }, cwd: '/', stdio: 'ignore', timeout: 2000 });
    probe = { at: Date.now(), ok: check.status === 0 };
  }
  if (!probe.ok) throw new SandboxProviderError('Linux 隔离启动失败。请核对 bubblewrap 和系统用户、网络命名空间支持，或换用已通过隔离检查的执行端。');
}

/** The operator installs this OS-isolation tool separately from Contractor's packages. */
export function sandboxProvider(directory = process.env.CONTRACTOR_SANDBOX_ROOT) {
  try {
    if (directory && !path.isAbsolute(directory)) throw new Error('expected an absolute path');
    const root = realpathSync(directory || path.dirname(createRequire(import.meta.url).resolve(name + '/package.json')));
    const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
    const cli = path.join(root, 'dist', 'cli.js');
    if (manifest.name !== name || manifest.version !== version || !existsSync(cli)) throw new Error('unexpected runtime');
    const zod = JSON.parse(readFileSync(createRequire(cli).resolve('zod/package.json'), 'utf8')) as { version?: string };
    if (zod.version !== zodVersion) throw new Error('unexpected zod version');
    verifyLinuxIsolation();
    return { root, cli };
  } catch (error) {
    if (error instanceof SandboxProviderError) throw error;
    throw new SandboxProviderError('执行机缺少已验证的隔离工具。请按执行端手册独立安装 SRT ' + version + ' 并设置 CONTRACTOR_SANDBOX_ROOT。');
  }
}
