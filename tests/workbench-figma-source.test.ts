import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { FigmaSources } from '../src/workbench/figma-source.ts';
import { FigmaAccess } from '../src/workbench/figma-access.ts';
import { knowledgeSource, readKnowledgeSource } from '../src/workbench/knowledge-sources.ts';
import { resourceSchema, resourceView } from '../src/workbench/project-resources.ts';

const resource = resourceSchema.parse({
  source: 'figma', externalId: 'BranchKey/1:2', state: 'bound',
  url: 'https://www.figma.com/design/FileKey/branch/BranchKey/test?node-id=1-2',
  knowledge: { format: 'figma-node', credential: 'STORE', owner: 'design', conditions: '门店推荐理由', preview: true },
});

test('仅导入已配置 Figma 节点，可见文本按原型版本留痕', async () => {
  const connection = knowledgeSource('store', resource)!;
  assert.equal(connection.visibility, 'restricted');
  assert.equal(knowledgeSource('store', { ...resource, externalId: 'DifferentFile/1:2' }), undefined);
  assert.equal(knowledgeSource('store', resource, 'other-node'), undefined);
  let version = '100';
  const reader = new FigmaSources(async (address, options) => {
    const url = new URL(String(address));
    assert.equal(url.origin, 'https://api.figma.com');
    assert.equal(url.pathname, '/v1/files/BranchKey/nodes');
    assert.equal(url.searchParams.get('ids'), '1:2');
    assert.equal(new Headers(options?.headers).get('x-figma-token'), 'test-token');
    assert.equal(options?.redirect, 'error');
    return Response.json({ version, nodes: {
      '1:2': { document: { id: '1:2', name: '门店反馈', type: 'FRAME', children: [
        { id: '1:3', name: '正文', type: 'TEXT', characters: '适合通勤' },
        { id: '1:4', name: '临时备忘', visible: false, type: 'TEXT', characters: '不可见正文' },
      ] } },
      '1:5': { document: { id: '1:5', name: '其它节点', type: 'TEXT', characters: '范围外正文' } },
    } });
  }, name => name === 'STORE' ? 'test-token' : undefined);
  const first = await readKnowledgeSource(connection, undefined, reader);
  assert.equal(first.body, '门店反馈\n适合通勤');
  assert.equal(first.source.url, 'https://www.figma.com/design/FileKey/branch/BranchKey/test?node-id=1-2&version-id=100');
  version = '101';
  const next = await readKnowledgeSource(connection, undefined, reader);
  assert.notEqual(next.source.fingerprint, first.source.fingerprint);
  assert.equal(next.source.authority, first.source.authority);
  const pinned = knowledgeSource('store', { ...resource, url: resource.url! + '&version-id=100' })!;
  await assert.rejects(readKnowledgeSource(pinned, undefined, reader), /节点或版本/);
});

test('Figma PNG 只取指定版本及节点，图片下载不携带读取凭据', async () => {
  let target = 'https://figma-alpha-api.s3.us-west-2.amazonaws.com/images/test';
  let downloads = 0;
  const reader = new FigmaSources(async (address, options) => {
    const url = new URL(String(address));
    if (url.hostname === 'api.figma.com') {
      assert.equal(url.pathname, '/v1/images/BranchKey');
      assert.deepEqual(Object.fromEntries(url.searchParams), { ids: '1:2', format: 'png', scale: '1', version: '101' });
      return Response.json({ images: { '1:2': target }, err: null });
    }
    assert.equal(new Headers(options?.headers).get('x-figma-token'), null);
    assert.equal(options?.redirect, 'error');
    downloads++;
    return new Response(Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0]));
  }, () => 'test-token');
  const scope = { file: 'BranchKey', node: '1:2', version: '101', credential: 'STORE', preview: true };
  assert.equal((await reader.preview(scope)).byteLength, 9);
  target = 'https://other.example/image';
  await assert.rejects(reader.preview(scope), /地址不可用/);
  await assert.rejects(reader.preview({ ...scope, preview: false }), /未开启/);
  assert.equal(downloads, 1);
});

test('Figma 新版只生成候选，源站拒绝后隐藏正文、派生知识及运行快照，重授权另起代次', { timeout: 25000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'contractor-figma-access-'));
  await mkdir(path.join(dir, 'console'));
  process.env.COLLAB_STATE_DIR = dir;
  process.env.CONTRACTOR_FIGMA_STORE = 'isolated-test-only';
  const fixture = path.join(dir, 'agent.mjs');
  await writeFile(fixture, 'console.log("核对完成，推荐理由先说场景。");');
  let version = '100';
  let forbidden = false;
  let nodeRequests = 0;
  t.mock.method(globalThis, 'fetch', async (address: URL) => {
    assert.equal(address.origin, 'https://api.figma.com');
    if (forbidden) return Response.json({ err: 'forbidden' }, { status: 403 });
    if (address.pathname.endsWith('/meta')) return Response.json({ file: { version, role: 'viewer' } });
    assert.ok(address.pathname.endsWith('/nodes'));
    nodeRequests++;
    return Response.json({ version, nodes: { '1:2': { document: {
      id: '1:2', type: 'TEXT', name: '推荐理由', characters: '试点口径-' + version,
    } } } });
  });
  const [{ openCollaboration }, { settingsSchema }, { ConsoleAuth }] = await Promise.all([
    import('../src/workbench/collaboration.ts'), import('../src/workbench/config.ts'), import('../src/console-auth.ts'),
  ]);
  const auth = new ConsoleAuth();
  await auth.ready();
  await auth.bootstrapOwner('design', 'fixture-password-only');
  for (const member of ['product', 'engineering']) await auth.createAccount(member, 'fixture-password-only', 'operator', 'design');
  const config = settingsSchema.parse({
    projects: [{ id: 'store', title: '门店推荐理由', members: ['design', 'product', 'engineering'], maintainers: ['product'], resources: [resource] }],
    functions: [{ id: 'review', title: '核对' }],
    agents: [{ id: 'reviewer', title: '核对 Agent', projects: ['store'], owner: 'engineering', kind: 'specialist', function: 'review',
      skill: '核对推荐理由', capability: '按已授权口径核对', engine: 'command', command: [process.execPath, fixture],
      execution: { kind: 'test', provider: 'fixture' }, model: 'fixture', active: true }],
  });
  config.projects[0]!.sourceHooks = { figma: 'TEST_FIG', acl: 'TEST_ACL' };
  const passcode = process.env.CONTRACTOR_HOOK_TEST_FIG = randomUUID();
  const token = process.env.CONTRACTOR_HOOK_TEST_ACL = randomUUID();
  t.after(() => { delete process.env.CONTRACTOR_HOOK_TEST_FIG; delete process.env.CONTRACTOR_HOOK_TEST_ACL; });
  const work = await openCollaboration(config, auth);
  t.after(async () => {
    await work.close();
    await rm(dir, { recursive: true, force: true });
    delete process.env.CONTRACTOR_FIGMA_STORE;
  });
  const status = () => work.figmaSourceStatus('design', 'store')[0]!;
  const ref = resourceView('store', resource).ref;
  const first = await work.importKnowledge('design', 'store', { resource: ref });
  await work.publish('design', first.id, first.revision);
  const input = work.start('product', { project: 'store', title: '核对推荐理由', request: '核对适用场景', agent: 'reviewer',
    material: [first.id], priority: 'normal', nonce: 'figma-source-test' });
  async function wait<T>(read: () => T | undefined | null) {
    for (let i = 0; i < 160; i++) {
      const item = read();
      if (item) return item;
      await delay(60);
    }
    assert.fail('等待核对工单超时');
  }
  const ticket = await wait(() => work.resolveStart('product', input.trigger));
  const grant = await wait(() => work.detail('design', ticket).requests.find(item => item.entry === first.id));
  work.changeAccess('design', ticket, grant.id, 'granted');
  const result = await wait(() => work.detail('product', ticket).result);
  await work.accept('product', ticket, result.revision, '仅门店试点', '已核对的门店推荐理由');
  work.voteFeedback('product', ticket, { revision: result.revision, sentiment: 'down', note: '受限原型的行宽反馈' });
  assert.equal(work.detail('product', ticket).feedback[0]?.note, '受限原型的行宽反馈');
  const derivedId = work.detail('product', ticket).candidate!;
  const derived = work.browse('product', 'store', '', true).find(item => item.id === derivedId);
  assert.ok(derived && 'revision' in derived && derived.revision);
  await work.publish('product', derivedId, derived.revision);

  version = '101';
  const hook = { event_type: 'FILE_VERSION_UPDATE', file_key: 'BranchKey', timestamp: new Date().toISOString(),
    webhook_id: 'test', version_id: '101', passcode, body: 'untrusted-content' };
  await assert.rejects(work.receiveSourceHook('store', 'figma', { ...hook, passcode: token }), { status: 403 });
  config.projects[0]!.observeSources = ['figma'];
  const previousReads = nodeRequests;
  await work.receiveSourceHook('store', 'figma', { ...hook, webhook_id: 'observed' });
  await work.refreshFigma();
  assert.equal(status().observe, true);
  assert.equal(status().adopted?.revision, '100');
  await assert.rejects(work.knowledgePreview('design', first.id, first.revision), { status: 409 });
  await assert.rejects(work.importKnowledge('design', 'store', { resource: ref }), { status: 409 });
  assert.equal(nodeRequests, previousReads);
  assert.equal(work.sourceLog('product', 'store').entries[0]!.decision, 'would_attach');
  config.projects[0]!.observeSources = [];
  await work.receiveSourceHook('store', 'figma', hook);
  await work.receiveSourceHook('store', 'figma', hook);
  assert.equal(nodeRequests, previousReads + 1);
  assert.ok(!JSON.stringify(work.sourceLog('product', 'store')).includes(passcode));
  const next = status().candidate!;
  assert.notEqual(next, first.id);
  assert.equal(status().revision, '101');
  assert.equal(status().adopted?.id, first.id);
  assert.equal(status().node, '1:2');
  assert.deepEqual(work.figmaSourceStatus('product', 'store'), []);

  assert.ok(work.browse('design', 'store', '试点口径-100').some(item => item.id === first.id));
  assert.ok(!work.browse('design', 'store', '试点口径-101').some(item => item.id === next));
  const before = nodeRequests;
  await work.refreshFigma();
  assert.equal(nodeRequests, before, '相同 Figma 版本不重复抓取节点');
  const candidate = work.browse('design', 'store', '', true).find(item => item.id === next);
  assert.ok(candidate && 'revision' in candidate && candidate.revision);
  const observe = (value: boolean) => work.setSourceMode('product', 'store',
    { source: 'figma', observe: value, revision: work.sourceLog('product', 'store').revision });
  observe(true);
  const preview = work.browse('design', 'store', '', true).find(item => item.id === next)!;
  assert.ok('sourceInfo' in preview && preview.sourceInfo?.observe && !preview.canPublish);
  await assert.rejects(async () => work.publish('design', next, candidate.revision), { status: 409 });
  assert.equal(nodeRequests, before);
  observe(false);
  await work.publish('design', next, candidate.revision);
  assert.equal(status().adopted?.id, next);
  assert.equal(work.executionSnapshot('product', ticket, result.run).readable, true);
  const awaiting = work.start('design', { project: 'store', title: '门店原型只读验收', request: '核对原型', agent: 'reviewer',
    material: [next], priority: 'normal', nonce: 'figma-recheck-test' });
  const reopened = await wait(() => work.resolveStart('design', awaiting.trigger));
  const lastGrant = await wait(() => work.detail('design', reopened).requests.find(item => item.entry === next));
  const ticketGrant = (id: string) => work.detail('design', reopened).requests.find(item => item.id === id)!;
  const inventory = (id: string) => work.projectKnowledgeAccess('design', 'store').find(item => item.id === id)!;
  assert.equal(ticketGrant(lastGrant.id).canGrant, true);
  work.changeAccess('design', reopened, lastGrant.id, 'granted');
  const oldResult = await wait(() => work.detail('design', reopened).result);
  assert.equal(ticketGrant(lastGrant.id).state, 'granted');
  assert.equal(inventory(lastGrant.id).state, 'granted');
  const waiting = work.start('product', { project: 'store', title: '等原型授权', request: '核对原型', agent: 'reviewer',
    material: [next], priority: 'normal', nonce: 'figma-pending-test' });
  const waitingTicket = await wait(() => work.resolveStart('product', waiting.trigger));
  const pending = await wait(() => work.detail('design', waitingTicket).requests.find(item => item.entry === next));
  assert.equal(inventory(pending.id).canGrant, true);

  forbidden = true;
  await work.refreshFigma();
  assert.equal(status().state, 'unavailable');
  assert.deepEqual(work.detail('product', ticket).feedback, []);
  assert.throws(() => work.voteFeedback('product', ticket, { revision: result.revision, sentiment: 'up' }), { status: 409 });
  assert.equal(status().adopted, undefined);
  assert.equal(status().node, undefined);
  assert.equal(status().revision, undefined);
  assert.equal(status().candidate, undefined);
  for (const row of [ticketGrant(lastGrant.id), inventory(lastGrant.id)]) {
    assert.equal(row.state, 'source-unavailable');
    assert.equal(row.approvalState, 'granted');
    assert.equal(row.canGrant, false);
    assert.equal(row.canRevoke, true);
  }
  assert.equal(inventory(pending.id).state, 'source-unavailable');
  assert.equal(inventory(pending.id).approvalState, 'requested');
  assert.equal(inventory(pending.id).canGrant, false);
  assert.throws(() => work.changeAccess('design', waitingTicket, pending.id, 'granted'), { status: 409 });
  assert.equal(work.executionSnapshot('product', ticket, result.run).readable, false);
  assert.ok(!work.projectKnowledgeGraph('product', 'store').nodes.some(node => node.revision === derived.revision));
  assert.ok(!JSON.stringify(work.browse('design', 'store', '', true)).includes('试点口径-'));
  assert.ok(!JSON.stringify(work.browse('product', 'store', '', true)).includes('已核对的门店推荐理由'));
  const restartedDb = new DatabaseSync(path.join(dir, 'orchestrator.sqlite'));
  try {
    const authority = knowledgeSource('store', resource)!.authority;
    const restarted = new FigmaAccess(restartedDb);
    assert.ok(restarted.get(authority).denied);
    assert.notEqual(restarted.authority(authority), authority);
  } finally { restartedDb.close(); }

  forbidden = false;
  await work.refreshFigma();
  assert.equal(status().state, 'verified');
  assert.notEqual(status().candidate, next, '恢复读取后重新生成候选');
  assert.equal(work.executionSnapshot('product', ticket, result.run).readable, false, '原代次的派生资料不恢复');

  const current = work.browse('design', 'store', '', true).find(item => item.id === status().candidate);
  assert.ok(current && 'revision' in current);
  await work.publish('design', current.id, current.revision);
  assert.equal(work.detail('design', reopened).result, undefined, '恢复连接也不重新打开旧成果');
  const payload = { kind: 'rechecked' as const, revision: oldResult.revision, reason: '相同 Figma 修订已重新授权', material: [current.id] };
  assert.throws(() => work.revise('engineering', reopened, payload), { status: 403 });
  const unrelated = work.addKnowledge('design', 'store', { title: '无关资料', body: '试点口径-101', conditions: '无关',
    kind: 'reference', visibility: 'restricted' });
  assert.throws(() => work.revise('design', reopened, { ...payload, material: [unrelated] }), { status: 409 });
  assert.deepEqual(work.revise('design', reopened, payload), { version: 2 });
  assert.deepEqual(work.revise('design', reopened, payload), { version: 2 });
  const freshGrant = await wait(() => work.detail('design', reopened).requests.find(item => item.entry === current.id));
  assert.notEqual(freshGrant.id, lastGrant.id);
  assert.equal(freshGrant.state, 'requested');
  assert.equal(freshGrant.approvalState, 'requested');
  assert.equal(ticketGrant(lastGrant.id).state, 'source-unavailable', '换凭据不会复活历史授权');
  work.changeAccess('design', reopened, freshGrant.id, 'granted');
  const recovered = await wait(() => work.detail('design', reopened).result);
  assert.equal(recovered.version, 2);
  assert.equal(work.detail('design', reopened).versions[0]?.text, undefined);
  assert.equal(work.executionSnapshot('design', reopened, oldResult.run).readable, false);
  const snapshot = work.executionSnapshot('design', reopened, recovered.run);
  assert.equal(snapshot.materials?.[0]?.id, current.id);
  assert.equal(snapshot.materials?.[0]?.sourceRevision, '101');
  assert.doesNotMatch(JSON.stringify(snapshot.contents), /task\.previous-output/);
  assert.equal(ticketGrant(freshGrant.id).state, 'granted');
  const deny = { sequence: 5, resource: ref, allowed: false };
  await assert.rejects(work.receiveSourceHook('store', 'acl', deny, passcode), { status: 403 });
  assert.deepEqual(await work.receiveSourceHook('store', 'acl', deny, token), { changed: true });
  assert.deepEqual(await work.receiveSourceHook('store', 'acl', { ...deny, sequence: 4, allowed: true }, token), { changed: false });
  await assert.rejects(work.receiveSourceHook('store', 'acl', { ...deny, allowed: true }, token), { status: 409 });
  assert.equal(work.executionSnapshot('design', reopened, recovered.run).readable, false);
  assert.equal(work.detail('design', reopened).result, undefined);
  await work.receiveSourceHook('store', 'acl', { ...deny, sequence: 6, allowed: true }, token);
  assert.equal(work.executionSnapshot('design', reopened, recovered.run).readable, false);
});
