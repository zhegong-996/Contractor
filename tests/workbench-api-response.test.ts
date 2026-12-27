import assert from 'node:assert/strict';
import test from 'node:test';
import { api } from '../workbench/src/api.ts';

test('未收到 JSON 回执时保留提交状态，不能视作成功或退出登录', async t => {
  let reply = '';
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(reply));
  await assert.rejects(api('project', { title: '门店推荐理由' }), { status: 502 });
  reply = '<html></html>';
  await assert.rejects(api('overview'), { status: 502 });
  reply = '{}';
  await assert.rejects(api('session'), { status: 502 });
  reply = '{"signedIn":false}';
  assert.deepEqual(await api('session'), { signedIn: false });
  assert.equal(fetch.mock.callCount(), 4);
});

test('门店原消息已落库但响应丢失，只查询同一账号原始回执，不重发正文', async t => {
  const calls: { url: string; method: string }[] = [];
  const nonce = '7b379592-4b80-4dfb-a794-78ce5fa38876';
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method ?? 'GET' });
    if (init.method === 'POST') throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify({ receipt: { id: 'original' } }));
  });
  for (const kind of ['messages', 'consult', 'ticket']) {
    const route = kind === 'ticket' ? 'ticket' : 'project/store/' + kind;
    assert.deepEqual(await api(route, { project: 'store', nonce, topic: 'screen', text: '门店推荐理由' }), { id: 'original' });
    assert.deepEqual(calls.splice(0), [
      { url: '/api/' + route, method: 'POST' },
      { url: '/api/project/store/submission-status?kind=' + kind + '&nonce=' + nonce + (kind === 'ticket' ? '' : '&topic=screen'), method: 'GET' },
    ]);
  }
});

test('验收超时只提示核对，不重放也不显示成功', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('Failed to fetch'); });
  await assert.rejects(api('ticket/test/accept', { revision: 'old' }), /验收结果尚未确认/);
  assert.equal(mock.mock.callCount(), 1);
});

test('已收到响应头但正文中断，六秒后只查消息回执，验收等待较长时间后退出且不重放', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const nonce = 'cbcf0b8a-cba2-4f37-835c-cba6098129b9';
  const written: string[] = [];
  const aborted: string[] = [];
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (init.method !== 'POST') {
      ++reads;
      assert.ok(url.includes('/submission-status?kind=messages&nonce=' + nonce));
      return new Response(JSON.stringify({ receipt: { id: '已有消息' } }));
    }
    written.push(url);
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"id":'));
        init.signal?.addEventListener('abort', () => {
          aborted.push(url);
          controller.error(new DOMException('Aborted', 'AbortError'));
        });
      },
    }));
  });
  const message = api('project/store/messages', { nonce, topic: 'screen', text: '小屏问题' });
  const sign = api('ticket/test/accept', { revision: 'current' });
  const uncertain = assert.rejects(sign, /验收结果尚未确认/);
  await new Promise<void>(done => setImmediate(done));
  t.mock.timers.tick(6001);
  assert.deepEqual(await message, { id: '已有消息' });
  assert.deepEqual(aborted, ['/api/project/store/messages']);
  t.mock.timers.tick(54_000);
  await uncertain;
  assert.equal(reads, 1);
  assert.deepEqual(written, ['/api/project/store/messages', '/api/ticket/test/accept']);
  assert.deepEqual(aborted, written);
});

test('验收回执只按本次点击和本版查询，查不到时提示核对，绝不重提', async t => {
  const input = { revision: 'b'.repeat(64), receiptId: '45b1b6b6-902e-4496-b1f9-45298c8fe23d' };
  const calls: string[] = [];
  let confirmed = true;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push((init.method ?? 'GET') + ' ' + url);
    if (init.method === 'POST') throw new TypeError('Failed to fetch');
    return Response.json({ receipt: confirmed ? { ok: true } : null });
  });
  const accept = () => api('ticket/demo/accept', input);
  assert.deepEqual(await accept(), { ok: true });
  const once = ['POST /api/ticket/demo/accept', 'GET /api/ticket/demo/acceptance-receipt?' + new URLSearchParams(input)];
  assert.deepEqual(calls.splice(0), once);
  confirmed = false;
  await assert.rejects(accept, /验收结果尚未确认/);
  assert.deepEqual(calls, once);
});
