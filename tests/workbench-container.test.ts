import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { containerEnvironment } from '../src/workbench/container-worker.ts';
import { SandboxProviderError } from '../src/workbench/sandbox-provider.ts';

test('容器预检、启动和停止沿用指定环境，不回落到别的服务或转发凭据', () => {
  const local = { PATH: '/usr/bin', HOME: '/home/runner' };
  const socket = 'unix:///work/contractor/docker.sock';
  const config = { ...local, DOCKER_HOST: socket, HOME_TOKEN: 'do-not-forward', HTTPS_PROXY: 'private' };
  assert.deepEqual(containerEnvironment(config), { ...local, DOCKER_HOST: socket });
  assert.deepEqual(containerEnvironment({ ...config, DOCKER_CONTEXT: 'dedicated' }), { ...local, DOCKER_CONTEXT: 'dedicated' });
  assert.deepEqual(containerEnvironment({ ...config, DOCKER_HOST: '' }), local);
  for (const override of ['tcp://example.invalid:1234', 'unix://relative', 'unix:///local.sock?private']) {
    assert.throws(() => containerEnvironment({ ...local, DOCKER_HOST: override }),
      e => e instanceof SandboxProviderError && e.message.includes('管理员') && !e.message.includes(override));
  }
});

test('Linux 容器两租户只读接单，停止等待原容器消失，恢复不重复领取', {
  skip: process.env.CONTRACTOR_TEST_CONTAINER !== '1', timeout: 60000,
}, async t => {
  const state = await mkdtemp(path.join(os.tmpdir(), 'contractor-container-'));
  process.env.COLLAB_STATE_DIR = state;
  await mkdir(path.join(state, 'console'));
  const docker = (args: string[], input?: string) => execFileSync('docker', args, { input, encoding: 'utf8', timeout: 25000 }).trim();
  const script = [
    'set -eu', 'test "$(id -u)" = 65534', 'test ! -e /var/run/docker.sock', 'test ! -e /tmp/marker',
    'test ! -e /sys/class/net/eth0', 'test -z "${HOME_TOKEN:-}"', 'if touch /forbidden 2>/dev/null; then exit 21; fi',
    'cat >/tmp/marker', 'grep -q store-check /tmp/marker; grep -q 只读检查 /tmp/marker',
    'if grep -q stop-run /tmp/marker; then sleep 35; fi',
    'if grep -q alice-only /tmp/marker; then ! grep -q bob-only /tmp/marker || exit 22; echo alice-ok; else grep -q bob-only /tmp/marker; echo bob-ok; fi',
    'echo "原型证据第二行"', 'sleep 2',
  ].join('\n');
  const image = docker(['build', '-q', '-'], 'FROM busybox:1.37.0\nCMD ' + JSON.stringify(['sh', '-c', script]) + '\n');
  const [{ openCollaboration }, { settingsSchema }, { ConsoleAuth }] = await Promise.all([
    import('../src/workbench/collaboration.ts'), import('../src/workbench/config.ts'), import('../src/console-auth.ts'),
  ]);
  const auth = new ConsoleAuth();
  await auth.ready();
  await auth.bootstrapOwner('alice', 'test-container-only');
  await auth.createAccount('bob', 'test-container-only', 'operator', 'alice');
  const agents = ['alice', 'bob'].map(owner => ({ id: owner, owner, title: owner, kind: 'specialist', function: 'checks',
    engine: 'command', model: 'offline-check', execution: { kind: 'container', provider: 'offline', image },
    projects: [owner], skill: '只读检查', capability: '小屏验收', active: true }));
  const config = settingsSchema.parse({ executionRuntime: 'contractor', localConcurrency: 2, agents, functions: [{ id: 'checks', title: '检查' }],
    projects: agents.map(({ owner }) => ({ id: owner, title: '门店推荐理由', members: [owner], maintainers: [owner] })) });
  const work = await openCollaboration(config, auth);
  t.after(async () => { await work.close(); await rm(state, { recursive: true, force: true }); });
  async function until<T>(get: () => T) {
    for (let i = 0; i < 150; i++) { const x = get(); if (x) return x; await delay(100); }
    throw new Error('等待容器任务超时');
  }
  const start = (actor: string, nonce: string) => work.start(actor, { project: actor, agent: actor,
    title: '门店推荐理由', request: 'store-check ' + actor + '-only ' + nonce, priority: 'normal', nonce, material: [] }, undefined, true).ticket!;
  const a = start('alice', 'first'), b = start('bob', 'second');
  assert.throws(() => work.detail('bob', a));
  assert.throws(() => work.setExecutionControl('bob', true, 0), { status: 403 });
  await until(() => work.detail('alice', a).runs[0]?.state === 'claimed' && work.detail('bob', b).runs[0]?.state === 'claimed');
  assert.equal((await until(() => work.detail('alice', a).result)).text, 'alice-ok\n原型证据第二行');
  assert.match((await until(() => work.detail('bob', b).result)).text, /bob-ok/);
  const c = start('alice', 'stop-run');
  const instances = () => docker(['ps', '-q', '--filter', 'ancestor=' + image]);
  await until(instances);
  const paused = work.setExecutionControl('alice', true, 0);
  assert.equal(paused.paused, true);
  await until(() => work.detail('alice', c).runs[0]?.state === 'cancelled');
  assert.equal(instances(), '');
  assert.equal(work.setExecutionControl('alice', false, paused.revision).paused, false);
  assert.equal(work.detail('alice', c).runs.length, 1);
});
