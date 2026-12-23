import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
test('GitHub 首次读取区分 Issue 元数据更新与正文编辑，失败可重试', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'contractor-github-opening-'));
  const priorPath = process.env.PATH;
  process.env.PATH = dir + path.delimiter + priorPath;
  t.after(async () => { process.env.PATH = priorPath; await rm(dir, { recursive: true, force: true }); });
  const response = path.join(dir, 'response.json');
  const calls = path.join(dir, 'calls');
  await writeFile(path.join(dir, 'gh'), [
    '#!' + process.execPath,
    'const fs = require("node:fs");',
    'if (process.argv[2] !== "api" || process.argv[3] !== "graphql") process.exit(2);',
    'fs.appendFileSync(' + JSON.stringify(calls) + ', "checked\\n");',
    'process.stdout.write(fs.readFileSync(' + JSON.stringify(response) + ', "utf8"));',
  ].join('\n'), { mode: 0o700 });
  const { githubInputs } = await import('../src/workbench/github-intake.ts');
  const repository = { id: '100', name: 'team/example' };
  const since = '2026-11-15T12:00:00Z', changedAt = '2026-11-15T12:00:05Z';
  const issue = { id: 154, node_id: 'I_example', number: 17, user: { id: 91, login: 'product', type: 'User' },
    created_at: since, updated_at: changedAt, body: '/协作 review 门店推荐理由',
    html_url: 'https://github.com/team/example/issues/17', state: 'open' };
  const node = { __typename: 'Issue', number: 17, body: issue.body, createdAt: since, lastEditedAt: null,
    repository: { nameWithOwner: repository.name } };
  await writeFile(response, '{}');
  await assert.rejects(githubInputs(repository, [issue], false, since));
  await writeFile(response, JSON.stringify({ data: { node } }));
  const [, accepted] = await githubInputs(repository, [issue], false, since);
  assert.ok(accepted);
  const [, first] = await githubInputs(repository, [{ ...issue, updated_at: since }], false, since);
  assert.equal(accepted.trigger.id, first?.trigger.id);
  assert.deepEqual((await githubInputs(repository, [issue], false, since, ID => ID === accepted.trigger.id))
    .map(event => event.evidence), ['issue']);
  assert.equal((await readFile(calls, 'utf8')).trim().split('\n').length, 2, '已处理的 Issue 后续更新不再验证开单');
  await writeFile(response, JSON.stringify({ data: { node: { ...node, lastEditedAt: changedAt } } }));
  assert.deepEqual((await githubInputs(repository, [issue], false, since)).map(event => event.evidence), ['issue']);
  assert.deepEqual((await githubInputs(repository, [issue], false, changedAt)).map(event => event.evidence), ['issue']);
});
