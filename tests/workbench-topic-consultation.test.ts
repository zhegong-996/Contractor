import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { Trigger } from '../upstream/superagent/src/core/index.ts';

test('项目会话按 Agent 隔离来源，同一请求重放只派一次，结果回到主题', { timeout: 30000 }, async t => {
  const state = await mkdtemp(path.join(os.tmpdir(), 'contractor-topic-consultation-'));
  process.env.COLLAB_STATE_DIR = state;
  await mkdir(path.join(state, 'console'));
  const worker = path.join(state, 'worker.mjs');
  await writeFile(worker, [
    "import {readFileSync} from 'node:fs';",
    "const context=JSON.parse(readFileSync(process.env.AGENT_AUTOLOOP_CONTEXT,'utf8'));",
    "const scope=JSON.stringify(context);",
    "const marker=process.argv[2]; const other=marker==='COPY_ONLY'?'WRAP_ONLY':'COPY_ONLY';",
    "if(!scope.includes(marker)||scope.includes(other)) process.exit(1);",
    "const prompt=process.argv[3];",
    "if(!prompt.includes('项目主题内的只读咨询')||!prompt.includes('knowledge.source')||prompt.includes('CODE_TEMPLATE_ONLY')) process.exit(1);",
    "const citation=context.events.find(e=>e.type==='knowledge.source').detail.match(/\\[记忆:[^\\]]+\\]/)[0];",
    "const body='查询结论 '+marker+'\\n\\n'+('详细说明。'.repeat(110))+'\\n\\n- 最后一项验收条件 '+citation;",
    "if(scope.includes('仅返回摘要测试')) { console.log('查询结论 '+citation); process.exit(0); }",
    "if(scope.includes('错误引用测试')) { console.log('咨询已回复\\n```agent-autoloop\\n'+JSON.stringify({events:[{id:'consultation-reply',type:'contractor.consultation-reply',detail:'没有引用的正文'}]})+'\\n```'); process.exit(0); }",
    "console.log('咨询已回复\\n```agent-autoloop\\n'+JSON.stringify({events:[{id:'consultation-reply',type:'contractor.consultation-reply',detail:body}]})+'\\n```');",
  ].join('\n'));
  const [{ openCollaboration }, { settingsSchema }, { ConsoleAuth }] = await Promise.all([
    import('../src/workbench/collaboration.ts'), import('../src/workbench/config.ts'), import('../src/console-auth.ts'), import('../src/upstream.ts'),
  ]);
  const auth = new ConsoleAuth();
  await auth.ready();
  await auth.bootstrapOwner('product', 'test-only-password');
  for (const actor of ['engineer', 'outsider']) await auth.createAccount(actor, 'test-only-password', 'operator', 'product');
  const config = settingsSchema.parse({
    workbenchPublicUrl: 'https://collab.example.com',
    projects: [{ id: 'store', title: '门店', parent: 'pilot', members: ['product', 'engineer'], maintainers: ['product'],
      topics: [{ id: 'recommendation', title: '推荐理由' }, { id: 'other', title: '其他', parent: 'recommendation' }],
      resources: [
        { source: 'github', externalId: 'team/test', label: '试验仓', state: 'bound', contributors: ['engineer'],
          execution: { base: 'main', paths: ['collab-pilot/'] } }] },
      { id: 'pilot', title: '内部项目线', parent: 'org', members: ['product'], maintainers: ['product'] },
      { id: 'org', title: '公司项目', members: ['product'], maintainers: ['product'] },
      { id: 'private-pilot', title: '子项目', parent: 'store', members: ['product'], maintainers: ['product'],
        topics: [{ id: 'private-review', title: '内部核对' }] }],
    attribution: { checkouts: { 'team/test': state }, entireCommand: process.execPath },
    functions: [{ id: 'review', title: '查资料' }],
    agents: [['copy-agent', 'product', 'COPY_ONLY'], ['wrap-agent', 'engineer', 'WRAP_ONLY']].map(([id, owner, marker]) => ({
      id, title: id, owner, kind: 'specialist', function: 'review', projects: id === 'copy-agent' ? ['store', 'private-pilot'] : ['store'], capability: '核对资料',
      active: true, engine: 'command', execution: { kind: 'test', provider: 'fixture' }, skill: 'CODE_TEMPLATE_ONLY 修改测试代码',
      command: [process.execPath, worker, marker, '{prompt}'],
    })),
  });
  const work = await openCollaboration(config, auth);
  t.after(async () => { await work.close(); await rm(state, { recursive: true, force: true }); });
  const material: string[] = [];
  for (const [title, body] of [['现行文案口径', 'COPY_ONLY'], ['已验收的小屏规则', 'WRAP_ONLY']]) {
    const id = work.addKnowledge('product', 'store', { title, body, conditions: '门店试点', kind: 'decision', visibility: 'project' });
    const entry = work.browse('product', 'store', '').find(row => row.id === id);
    assert.ok(entry && 'revision' in entry);
    if (entry.state === 'candidate') await work.publish('product', id, entry.revision);
    material.push(id);
  }
  config.projects[0]!.consultations = [{ topic: 'recommendation',
    agents: [{ agent: 'copy-agent', material: [material[0]!] }, { agent: 'wrap-agent', material: [material[1]!] }] }];
  const input = { topic: 'recommendation', text: '帮我核对文案和小屏，需要改代码先说明', nonce: randomUUID() };
  const batch = await work.consultTopic('product', 'store', input);
  assert.equal(new Set(batch.tickets).size, 2);
  assert.deepEqual(await work.consultTopic('product', 'store', input), batch);
  await assert.rejects(work.consultTopic('outsider', 'store', input), { status: 404 });
  await assert.rejects(work.consultTopic('product', 'store', { ...input, topic: 'other' }), { status: 409 });
  const web = { ...input, nonce: randomUUID(), agents: ['copy-agent'] };
  const webBatch = await work.consultTopic('product', 'store', web);
  assert.deepEqual(await work.consultTopic('product', 'store', web), webBatch);
  await assert.rejects(work.consultTopic('product', 'store', { ...web, text: '变更后的内容' }), { status: 409 });
  for (let step = 0; step < 65 && [...batch.tickets,...webBatch.tickets].some(id => !work.detail('product', id).result); step++) await delay(250);
  const conversation = work.conversation('engineer', 'store', { topic: input.topic });
  assert.equal(conversation.length, 2);
  assert.equal(conversation.find(row => row.id === batch.id)?.channel, 'web');
  assert.equal(conversation.find(row => row.id === webBatch.id)?.channel, 'web');
  const answers = conversation.find(row => row.id === batch.id)?.consultations;
  assert.deepEqual(answers?.map(item => [item.speaker.id, item.status, item.evidence?.map(ref => ref.id)]),
    [['copy-agent', 'answered', [material[0]]], ['wrap-agent', 'answered', [material[1]]]]);
  assert.ok(answers?.every(reply => reply.text && reply.text.length > 500
    && reply.text.endsWith('\n\n- 最后一项验收条件') && !reply.text.includes('[记忆:')));
  for (const reply of answers ?? []) {
    const result = work.detail('product', reply.ticket).result;
    assert.equal(reply.run, result?.run);
    assert.equal(reply.attempt, result?.attempt);
    assert.equal(reply.device, '工作台运行时');
  }
  for (const reply of answers ?? []) {
    const focused = work.conversation('engineer', 'store', { topic: input.topic, reply: reply.ticket });
    assert.deepEqual(focused.map(item => item.consultations), [[reply]]);
    assert.throws(() => work.conversation('engineer', 'store', { topic: 'other', reply: reply.ticket }), { status: 404 });
    assert.throws(() => work.conversation('outsider', 'store', { topic: input.topic, reply: reply.ticket }), { status: 404 });
  }
  for (const ticket of [...batch.tickets, ...webBatch.tickets]) {
    const item = work.detail('product', ticket);
    assert.equal(item.runs.length, 1);
    assert.equal(item.work.development, undefined);
    assert.equal(item.actions.accept, false);
    assert.ok(item.result);
    await assert.rejects(work.accept('product', ticket, item.result.revision, '', ''), { status: 409 });
  }
  assert.equal(work.needsYou('product').some(item => item.kind === 'acceptance'), false);
  for (const [text, summary] of [['仅返回摘要测试', '完整回复'], ['错误引用测试', '资料引用']] as const) {
    const rejected = await work.consultTopic('product', 'store', { ...web, text, nonce: randomUUID() });
    const ticket = rejected.tickets[0]!;
    for (let step = 0; step < 40 && work.detail('product', ticket).report?.state !== 'blocked'; step++) await delay(150);
    const detail = work.detail('product', ticket);
    assert.equal(detail.report?.state, 'blocked');
    assert.ok(detail.report.summary.includes(summary));
    assert.equal(detail.result, undefined);
  }
  const source = work.postConversation('engineer', 'store', { topic: input.topic, text: '请核对小屏溢出', nonce: randomUUID() });
  const sourceTask = { project: 'store', topic: input.topic, title: '确需修改小屏', priority: 'normal' as const,
    request: '经人决定后再调整小屏', nonce: randomUUID(), material: [], agent: 'wrap-agent', sourceMessage: source.id };
  for (const wrong of [{ topic: 'other' }, { topic: undefined }, { sourceMessage: randomUUID() }, { personal: true }]) {
    assert.throws(() => work.start('product', { ...sourceTask, ...wrong }), { status: 409 });
  }
  const wantsChange = work.start('product', { ...sourceTask,
    target: work.overview('product').projects[0]!.deliveryTargets[0]!.ref }, undefined, true);
  assert.ok(wantsChange.ticket);
  const thread = work.conversation('engineer', 'store', { topic: input.topic, message: source.id });
  assert.deepEqual(thread.find(row => row.id === source.id)?.assigned.map(item => item.id), [wantsChange.ticket]);
  assert.equal(work.detail('product', wantsChange.ticket).work.sourceMessage, source.id);
  assert.equal(work.conversation('product', 'store', { topic: 'other' }).some(row => row.assigned.length), false);
  assert.ok(work.needsYou('engineer').some(item => item.ticket === wantsChange.ticket && item.kind === 'development'));
  assert.equal(work.detail('product', wantsChange.ticket).runs.length, 0);
});
