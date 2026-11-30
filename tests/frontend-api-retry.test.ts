import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchWithNetworkRetry, safelyRepeatableRequest } from '../workbench/src/api.ts';

test('登录和管理读取遇到 TLS 或连接重置时有限重试，成功后返回原响应', async () => {
  let calls = 0;
  const response = await fetchWithNetworkRetry('https://collab.example.com/api/login', { method: 'POST' }, 2, async () => {
    calls += 1;
    if (calls < 3) throw new TypeError('Client network socket disconnected before secure TLS connection was established');
    return new Response('{"ok":true}', { status: 200 });
  }, async () => undefined);
  assert.equal(response.status, 200);
  assert.equal(calls, 3);
});

test('业务拒绝和主动取消不会重试', async () => {
  let calls = 0;
  await assert.rejects(fetchWithNetworkRetry('/api/session', {}, 2, async () => {
    calls += 1;
    throw new DOMException('Aborted', 'AbortError');
  }, async () => undefined), { name: 'AbortError' });
  assert.equal(calls, 1);

  calls = 0;
  const response = await fetchWithNetworkRetry('/api/session', {}, 2, async () => {
    calls += 1;
    return new Response('{"error":"denied"}', { status: 403 });
  }, async () => undefined);
  assert.equal(response.status, 403);
  assert.equal(calls, 1);
});

test('公网网关超时会重试，成功响应覆盖前一次超时', async () => {
  const statuses = [502, 503, 200];
  let calls = 0;
  const response = await fetchWithNetworkRetry('/api/session', {}, 2, async () => {
    calls += 1;
    return new Response('{}', { status: statuses.shift()! });
  }, async () => undefined);
  assert.equal(response.status, 200);
  assert.equal(calls, 3);
});

test('TLS 握手悬挂会在单次请求超时后有限重试', async () => {
  let calls = 0;
  const response = await fetchWithNetworkRetry('/api/session', {}, 2, async (_input, init) => {
    calls += 1;
    if (calls === 1) return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    });
    return new Response('{"signedIn":true}', { status: 200 });
  }, async () => undefined, 20);
  assert.equal(response.status, 200);
  assert.equal(calls, 2);
});

test('请求等待期间由调用方主动取消时立即停止且只调用一次', async () => {
  const controller = new AbortController();
  let calls = 0;
  const request = fetchWithNetworkRetry('/api/session', { signal: controller.signal }, 2, async (_input, init) => {
    calls += 1;
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    });
  }, async () => undefined, 1_000);
  controller.abort();
  await assert.rejects(request, { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('只有读取、登录和带幂等 nonce 的操作可自动重试', () => {
  assert.equal(safelyRepeatableRequest('session', undefined), true);
  assert.equal(safelyRepeatableRequest('login', { username: 'member' }), true);
  assert.equal(safelyRepeatableRequest('ticket', { nonce: 'stable-request', title: '门店推荐理由' }), true);
  assert.equal(safelyRepeatableRequest('ticket/1/answer', { choice: 1 }), false);
});

test('读取重试用尽后保留原始网络错误', async () => {
  let calls = 0;
  await assert.rejects(fetchWithNetworkRetry('/api/session', {}, 1, async () => {
    calls += 1;
    throw new TypeError('Failed to fetch');
  }, async () => undefined), { name: 'TypeError', message: 'Failed to fetch' });
  assert.equal(calls, 2);
});
