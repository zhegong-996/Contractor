import test from 'node:test';
import assert from 'node:assert/strict';
import { readMessage, resultFrom } from '../upstream/autoloop/worker/contract.ts';
import { adapterFor } from '../upstream/autoloop/worker/agents.ts';
import { allowedFile, parsePr } from '../src/github.ts';
test('upstream receipt parsing preserves human wait and rejects malformed receipts', () => {
  const said = '待你处理：需要确认范围\n```agent-autoloop\n{"ask":[{"title":"选择范围","text":"请选择","options":["本次任务","整个项目"],"about":"只继续剩余工作"}]}\n```';
  assert.equal(resultFrom(readMessage(said), {}).result.ask?.length, 1);
  assert.match(resultFrom(readMessage('完成\n```agent-autoloop\n{"grant":"all"}\n```'), {}).problem!, /字段/);
});
test('publisher rejects traversal, near-prefix paths and foreign repository PR links', () => {
  assert.equal(allowedFile('collab-pilot/index.html', ['collab-pilot/']), true);
  for (const file of ['../secret', '/etc/passwd', 'collab-pilot/../README.md', 'collab-pilot-evil/file', '.env']) assert.equal(allowedFile(file, ['collab-pilot/']), false);
  assert.equal(parsePr('https://github.com/owner/repo/pull/12', 'owner/repo'), 12);
  for (const url of ['https://github.com/owner/other/pull/12', 'https://github.com.evil/owner/repo/pull/12', 'https://github.com/owner/repo/pull/12/commits']) assert.throws(() => parsePr(url, 'owner/repo'));
});
test('generic command adapter uses argv substitution without a shell', async () => {
  const adapter = await adapterFor('command');
  const argv = adapter.command({ prompt: 'hello $(touch /tmp/not-allowed)', session: 's', resume: null, cwd: '/tmp', access: 'edit', folder: '/tmp', contextFile: '/tmp/context', command: ['my-agent', '-p', '{prompt}'] });
  assert.deepEqual(argv, ['my-agent', '-p', 'hello $(touch /tmp/not-allowed)']);
  assert.equal(adapter.read('partial', null, '').text, undefined);
  assert.ok(adapter.read('', 1, 'actual failure').error);
});
