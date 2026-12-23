import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import type { Adapter, Job } from './execution/protocol.ts';
import { executable } from './execution/cli.ts';
import type { RunnerAgent } from './runner-profile.ts';

const exec = promisify(execFile);
const label = 'contractor.scope';
const helper = fileURLToPath(new URL('./container-launch.mjs', import.meta.url));
const env = () => ({ PATH: process.env.PATH, HOME: process.env.HOME, DOCKER_CONTEXT: process.env.DOCKER_CONTEXT });

/** Only a trusted, preinstalled immutable image. No host mounts, credentials, networking or user-supplied flags. */
export async function prepareContainer(agent: RunnerAgent, job: Job, authority: unknown) {
  const image = agent.execution?.image;
  if (!image || !/^(?:[a-z0-9][a-z0-9./:_-]*@)?sha256:[a-f0-9]{64}$/.test(image) || !agent.model || agent.engine !== 'command' || agent.execution?.kind !== 'container'
    || job.agent.access !== 'read') throw new Error('容器只支持离线只读任务');
  const docker = executable('docker');
  const { stdout } = await exec(docker, ['image', 'inspect', '--format', '{{json .Config.Volumes}}', image],
    { env: env(), timeout: 5000, maxBuffer: 65536 });
  if (Object.keys(JSON.parse(stdout) ?? {}).length) throw new Error('容器镜像不能声明共享卷');
  const scope = createHash('sha256').update(JSON.stringify([agent.owner, authority, job.run, job.attempt, job.token])).digest('hex');
  const daemon = (await exec(docker, ['info', '--format', '{{.ID}}'], { env: env(), timeout: 5000 })).stdout.trim();
  if (!daemon) throw new Error('无法确认容器守护进程');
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
  const run = (args: string[]) => exec(docker, args, { env: env(), timeout: 5000, maxBuffer: 4096 });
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
