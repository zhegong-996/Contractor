import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openSuperAgentPolicy, openSuperAgentStore } from '../src/superagent-ports.ts';
import { prepareMobile } from '../scripts/prepare-mobile.ts';

test('工作台首次建库和重新打开不加载外部聊天适配器，旧格式账本保持原样', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'contractor-mobile-'));
  const db = path.join(dir, 'orchestrator.sqlite');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const loaded = new Set<string>();
  const hook = registerHooks({ resolve(id, context, next) {
    const ref = next(id, context);
    if (/\/superagent\/src\/(sources\/|infra\/(commands|environment)\.ts|setup\.ts|app\/migration\.ts)/.test(ref.url)) loaded.add(ref.url.split('/').at(-1)!);
    return ref;
  } });
  try {
    const first = await openSuperAgentStore(db);
    first.close();
    const { SettingsSchema } = await openSuperAgentPolicy();
    assert.ok(SettingsSchema.safeParse({ policy: { sources: {} }, eval: { mode: 'observe' } }).success);
    const reopened = await openSuperAgentStore(db);
    assert.deepEqual([...loaded].filter(name => name !== 'github-trigger.ts'), []);
    assert.equal(reopened.db.prepare("SELECT value FROM kv WHERE key='schema'").get()?.value, '11');
    reopened.db.exec("UPDATE kv SET value='10' WHERE key='schema'");
    reopened.close();
    await assert.rejects(openSuperAgentStore(db), /版本 11/);
    const { DatabaseSync } = await import('node:sqlite');
    const original = new DatabaseSync(db, { readOnly: true });
    assert.equal(original.prepare("SELECT value FROM kv WHERE key='schema'").get()?.value, '10');
    original.close();
  } finally { hook.deregister(); }
});

test('移动配置预检保留项目与代码仓库，原始输入保持不变', () => {
  const original = { crossChannel: { githubPollSeconds: 60 }, projects: [{ id: 'store', title: '门店推荐理由',
    members: ['staff'], maintainers: ['staff'], resources: [{ source: 'github', externalId: 'team/shop', digest: false }] }] };
  const mobile = prepareMobile(original);
  assert.deepEqual(mobile.github, { githubPollSeconds: 60 });
  assert.equal(mobile.projects[0].resources[0].externalId, 'team/shop');
  assert.ok(!('digest' in mobile.projects[0].resources[0]));
  assert.equal(original.projects[0]!.resources[0]!.digest, false);
  assert.throws(() => prepareMobile({ ...original, github: {} }), /两份 GitHub/);
  assert.throws(() => prepareMobile({ ...original, unknown: {} }), /未写入/);
});

test('主屏应用只申请工作台自身的资源，不缓存会话或离线重发', async () => {
  const base = new URL('../workbench/public/', import.meta.url);
  const manifest = JSON.parse(await readFile(new URL('manifest.webmanifest', base), 'utf8'));
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.display, 'standalone');
  for (const entry of manifest.icons) {
    const icon = await readFile(new URL(entry.src.slice(1), base));
    assert.equal(icon.readUInt32BE(16) + 'x' + icon.readUInt32BE(20), entry.sizes);
  }
  const worker = await readFile(new URL('sw.js', base), 'utf8');
  assert.doesNotMatch(worker, /caches\.|indexedDB|backgroundSync|https?:\/\//);
  assert.match(worker, /mode !== 'navigate'/);
});

test('离线页错过 online 事件可自行恢复，只探测首页，无权限数据或动作重放，导航失败不循环', async () => {
  const { runInNewContext } = await import('node:vm');
  const worker = await readFile(new URL('../workbench/public/sw.js', import.meta.url), 'utf8');
  const html = runInNewContext(worker + '\nlanding', { self: { addEventListener() {} } }) as string;
  const script = html.match(/<script>([\s\S]+)<\/script>/)![1];
  const homepage = await readFile(new URL('../workbench/index.html', import.meta.url), 'utf8');
  const testPage = (hash: string, state: Record<string, unknown> = {}, online = true) => {
    const timers = new Map<number, () => void>();
    const listeners: Record<string, () => void> = {};
    const log: { url: string; options: RequestInit }[] = [];
    const page = { reloads: 0, hash, state, log, listeners, timers, body: homepage, navigator: { onLine: online } };
    let i = 0;
    const on = (key: string, fn: () => void) => { listeners[key] = fn; };
    runInNewContext(script, {
      fetch: async (url: string, options: RequestInit) => {
        log.push({ url, options });
        return new Response(page.body);
      },
      document: { hidden: false, querySelector: () => ({ addEventListener: on }), addEventListener: on },
      window: { addEventListener: on }, navigator: page.navigator, AbortController,
      history: { state, replaceState: (next: Record<string, unknown>, _: string, url?: string) => {
        page.state = next;
        if (url === '/') page.hash = '';
      } },
      location: { hash, reload: () => { page.reloads++; } },
      setTimeout: (cb: () => void) => { timers.set(++i, cb); return i; },
      clearTimeout: (id: number) => timers.delete(id),
    });
    return Object.assign(page, { async step() {
      const first = timers.entries().next().value;
      if (first) { timers.delete(first[0]); await first[1](); }
      await new Promise(resolve => setImmediate(resolve));
    } });
  };
  const route = '#/store/chat/screen';
  const p = testPage(route);
  await p.step();
  assert.equal(p.reloads, 1);
  assert.equal(p.hash, route);
  assert.equal(p.log.length, 1);
  const request = p.log[0]!;
  assert.equal(request.url, '/');
  assert.equal(request.options.credentials, 'omit');
  assert.equal(request.options.method ?? 'GET', 'GET');
  assert.equal(request.options.cache, 'no-store');
  p.listeners.online?.();
  await p.step();
  assert.equal(p.reloads, 1);
  const failedNavigation = testPage(route, p.state);
  await failedNavigation.step();
  assert.equal(failedNavigation.reloads, 0);
  const transient = testPage(route);
  transient.body = 'Portal';
  await transient.step();
  assert.equal(transient.reloads, 0);
  transient.body = homepage;
  await transient.step();
  assert.equal(transient.reloads, 1);
  const offline = testPage('#/activate/never-retain-this', {}, false);
  await offline.step();
  assert.equal(offline.log.length, 0);
  assert.equal(offline.hash, '');
  offline.navigator.onLine = true;
  offline.listeners.online!();
  await offline.step();
  assert.equal(offline.reloads, 1);
  const stillDown = testPage(route);
  stillDown.body = 'Unavailable';
  for (let i = 0; i < 12; i++) await stillDown.step();
  assert.equal(stillDown.timers.size, 0);
  assert.equal(stillDown.reloads, 0);
  assert(stillDown.log.length > 1 && stillDown.log.length < 7);
  stillDown.listeners.click!();
  assert.equal(stillDown.reloads, 1);
});
