import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import type { Adapter, Job } from './execution/protocol.ts';
import { executable } from './execution/cli.ts';
import type { RunnerAgent } from './runner-profile.ts';
import { SandboxProviderError } from './sandbox-provider.ts';

const exec = promisify(execFile);
const label = 'contractor.scope';
const helper = fileURLToPath(new URL('./container-launch.mjs', import.meta.url));
// The same trusted host selection must reach preflight, launch and stop. Never forward
// credentials, proxy variables or a socket supplied by a job to the container.
export function containerEnvironment(source: NodeJS.ProcessEnv = process.env) {
  const { PATH, HOME, DOCKER_CONTEXT, DOCKER_HOST } = source;
  if (DOCKER_CONTEXT) return { PATH, HOME, DOCKER_CONTEXT };
  if (!DOCKER_HOST) return { PATH, HOME };
  if (!/^unix:\/\/\/[^/?#\0\r\n][^?#\0\r\n]*$/.test(DOCKER_HOST))
    throw new SandboxProviderError('请执行端管理员选择已配置的 Docker 环境或本机套接字，再继续原工单。');
  return { PATH, HOME, DOCKER_HOST };
}

/** Only a trusted, preinstalled immutable image. No host mounts, credentials, networking or user-supplied flags. */
export async function prepareContainer(agent: RunnerAgent, job: Job, authority: unknown) {
  const image = agent.execution?.image;
  if (!image || !/^(?:[a-z0-9][a-z0-9./:_-]*@)?sha256:[a-f0-9]{64}$/.test(image) || !agent.model || agent.engine !== 'command' || agent.execution?.kind !== 'container'
    || job.agent.access !== 'read') throw new Error('容器只支持离线只读任务');
  const env = containerEnvironment();
  const unavailable = () => new SandboxProviderError('无法连接指定的容器服务，请执行端管理员核对 Docker 环境后继续原工单。');
  let docker: string, daemon: string;
  try {
    docker = executable('docker');
    daemon = (await exec(docker, ['info', '--format', '{{.ID}}'], { env, timeout: 5000 })).stdout.trim();
  } catch { throw unavailable(); }
  if (!daemon) throw unavailable();
  const { stdout } = await exec(docker, ['image', 'inspect', '--format', '{{json .Config.Volumes}}', image],
    { env, timeout: 5000, maxBuffer: 65536 }).catch(() => {
      throw new SandboxProviderError('指定环境未能核对执行镜像，请执行端管理员检查已安装的镜像版本后继续原工单。');
    });
  if (Object.keys(JSON.parse(stdout) ?? {}).length)
    throw new SandboxProviderError('此镜像声明了共享卷，请执行端管理员改用无共享卷的只读镜像。');
  const scope = createHash('sha256').update(JSON.stringify([agent.owner, authority, job.run, job.attempt, job.token])).digest('hex');
  const command = [docker, scope, image, daemon];
  return {
    job: { ...job, session: null, agent: { ...job.agent, use: 'contractor-container', command } },
    isolation: { scope, owner: agent.owner, agent: agent.id, model: agent.model, provider: agent.execution.provider,
      credentialVersion: 'none', executableVersion: image, boundary: 'container' as const },
  };
}

export const containerAdapter: Adapter = {
  command(turn) {
    if (!turn.command || turn.command.length !== 4 || turn.access !== 'read') throw new Error('容器配置已变化');
    const file = path.join(turn.folder, 'container-input.json');
    writeFileSync(file, JSON.stringify({ prompt: turn.prompt.replaceAll(turn.contextFile, 'stdin.context'),
      context: JSON.parse(readFileSync(turn.contextFile, 'utf8')) }), { mode: 0o600, flag: 'wx' });
    return [process.execPath, helper, ...turn.command, file];
  },
  read(stdout, code) {
    if (code !== 0) return { error: '容器未正常交付，请核对执行记录', retryable: false };
    return { text: stdout, finished: true };
  },
};

// Exiting the docker client is not proof that the container stopped. Query the original daemon before settlement.
export async function containerStopped(job: Job, cancel: boolean) {
  const [docker, scope, , daemon] = job.agent.command ?? [];
  if (!docker || !scope || !/^[a-f0-9]{64}$/.test(scope)) return false;
  const run = (args: string[]) => exec(docker, args, { env: containerEnvironment(), timeout: 5000, maxBuffer: 4096 });
  const list = async () => (await run(['ps', '-aq', '--no-trunc', '--filter', 'label=' + label + '=' + scope])).stdout.trim();
  try {
    if (!daemon || (await run(['info', '--format', '{{.ID}}'])).stdout.trim() !== daemon) return false;
    const id = await list();
    if (!id) return true;
    if (!/^[a-f0-9]{64}$/.test(id)) return false;
    if (cancel) await run(['rm', '-f', id]);
    else await run(['rm', id]);
    return !(await list());
  } catch { return false; }
}
