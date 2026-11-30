import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

test('远程 Codex 启动前额度失败释放积分预留且不改排新执行', { timeout: 25000 }, async t => {
  const state = await mkdtemp(path.join(os.tmpdir(), 'contractor-prelaunch-failure-'));
  process.env.COLLAB_STATE_DIR = state;
  await mkdir(path.join(state, 'console'));
  const [{ openCollaboration }, { settingsSchema }, { ConsoleAuth }] = await Promise.all([
    import('../src/workbench/collaboration.ts'),
    import('../src/workbench/config.ts'),
    import('../src/console-auth.ts'),
  ]);
  const auth = new ConsoleAuth();
  await auth.ready();
  await auth.bootstrapOwner('product', 'prelaunch-failure-password');
  const config = settingsSchema.parse({
    executionRuntime: 'contractor',
    remoteRunnerPort: 4339,
    projects: [{ id: 'store', title: '门店推荐理由', members: ['product'], maintainers: ['product'] }],
    functions: [{ id: 'review', title: '核对推荐理由' }],
    agents: [{
      id: 'codex', title: '原远程 Codex', owner: 'product', projects: ['store'], kind: 'personal',
      function: 'review', engine: 'codex', model: 'gpt-6.1-sol',
      execution: { kind: 'remote', provider: 'openai', credential: 'test' }, active: true,
      capability: '核对门店推荐理由', skill: '只读取本工单授权的门店资料。',
    }],
  });
  const work = await openCollaboration(config, auth);
  t.after(async () => {
    await work.close();
    await rm(state, { recursive: true, force: true });
  });
  work.setPointPolicy('product', {
    enabled: true,
    tokensPerPoint: 1000,
    rates: [{ provider: 'openai', model: 'gpt-6.1-sol', multiplier: 3, reserveTokens: 10_000 }],
  });
  work.setPointLimit('product', { kind: 'project', subject: 'store', period: 'day', limit: 30 });
  const code = work.issueDevicePair('product', 'store', 'codex', true).code;
  const device = work.pairDevice(code, '原远程 Codex', true);
  const poll = (running: number[] = []) => ({ claim: randomUUID(), capacity: !running.length, wait: 0, running });
  const wait = async <T>(read: () => T | undefined | Promise<T | undefined>, condition: string): Promise<T> => {
    for (let attempt = 0; attempt < 160; attempt++) {
      const value = await read();
      if (value !== undefined) return value;
      await delay(50);
    }
    assert.fail(condition);
  };

  const started = work.start('product', {
    project: 'store', title: '门店推荐理由小屏核对', request: '核对小屏长文本验收条件',
    agent: 'codex', device: device.id, nonce: randomUUID(), material: [], priority: 'normal',
  });
  const ticket = await wait(() => work.resolveStart('product', started.trigger) ?? undefined, '工单建立超时');
  const job = await wait(async () => (await work.deviceWork(device.token, poll(), true)).job ?? undefined, '远程执行端未领取');
  assert.equal(work.projectUsage('product', 'store').pointAttempts[0]?.outstanding, 30);

  const failure = {
    outcome: 'failed' as const,
    error: 'You’ve hit your usage limit. Try again at Dec 2nd, 2026 8:38 AM.',
    retryable: false,
    notLaunched: true,
  };
  const stop = { attempt: job.attempt, state: 'not-launched' as const };
  await work.deviceResult(device.token, job.run, job.token, failure, true, stop);
  await work.deviceResult(device.token, job.run, job.token, failure, true, stop);

  const detail = work.detail('product', ticket);
  assert.equal(detail.runs.length, 1);
  assert.equal(detail.runs[0]?.state, 'failed');
  const usage = work.projectUsage('product', 'store');
  assert.equal(usage.attempts.length, 1, '重复回执不能增加执行次数');
  assert.equal(usage.pointAttempts.length, 1, '重复回执不能增加积分记录');
  assert.equal(usage.attempts[0]?.billing?.status, 'not-launched');
  assert.equal(usage.unpriced, 0, '未启动不能显示为价格未知的消耗');
  assert.deepEqual(
    [usage.pointAttempts[0]?.charged, usage.pointAttempts[0]?.outstanding, usage.pointAttempts[0]?.state],
    [0, 0, 'not-launched'],
  );
  const budget = work.budgetPools('product', 'store').find(pool => pool.kind === 'execution');
  assert.equal(budget?.pending, 0, '启动前失败不能继续占用执行租约预留');
  assert.equal((await work.deviceWork(device.token, poll(), true)).job, undefined, '不可重试的失败不能自动派发新执行');
});
