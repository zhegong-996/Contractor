import assert from 'node:assert/strict';
import test from 'node:test';
import { acceptedChildEvidence } from '../src/workbench/delegation-evidence.ts';
import { report } from '../src/workbench/execution/worker.ts';
import type { Review } from '../src/workbench/iterations.ts';

test('转委托 · 保留全文、原型修订和本次验收的截图与录像索引，不把旧提交的附件算入', () => {
  const revision = 'a'.repeat(64);
  const head = 'b'.repeat(40);
  const url = 'https://www.figma.com/design/ExampleFile/store?node-id=2-4';
  const tail = '\n📱 280px 通过\n' + url + '\n见截图 mobile.png';
  const proof = { head, checkId: 33, executor: 'github-actions' as const, plan: 'plan', run: 8, attempt: 1, artifact: 7,
    captures: true as const, browser: 'chromium', labels: [], url: 'https://github.com/example/test/actions/runs/8/attempts/1',
    cases: [{ id: 'small', passed: true, detail: '280px 通过' }] };
  const accepted: Review = { version: 2, revision, kind: 'accepted', actor: 'qa', at: new Date().toISOString(), commit: head,
    product: { ready: true, head, cases: [], manualHistory: [], execution: { check: 'small', target: 'GitHub Actions', proof, history: [proof] } } };
  for (const length of [2999, 3000, 3001, 4000]) {
    const text = '测'.repeat(length - tail.length) + tail;
    const reading = report({ text, finished: true }, undefined, 'command');
    assert.equal(reading.events?.[0]?.detail, text);
    const payload = { child: 'prototype', duty: 'design', output: { text, version: 2, revision, run: 23, sources: [], at: accepted.at },
      accepted, citations: [{ id: 'figma', revision, title: '原型', source: { url, revision: '2', authority: 'private', resource: 'xx', fingerprint: 'yy' } }] };
    const handoff = acceptedChildEvidence(payload)!;
    assert.equal(handoff.body, text);
    assert.equal(handoff.truncated, false);
    assert.deepEqual(handoff.citations[0]?.original, { url, revision: '2' });
    assert.ok(!JSON.stringify(handoff).includes('private'));
    assert.deepEqual(handoff.attachments.map(item => item.kind), ['screenshot', 'recording']);
    assert.ok(handoff.attachments[0]!.href.includes('revision=' + revision + '&check=33&case=small'));
    assert.deepEqual(acceptedChildEvidence({ ...payload, accepted: { ...accepted, commit: 'c'.repeat(40) } })?.attachments, []);
    assert.equal(acceptedChildEvidence({ ...payload, accepted: { ...accepted, revision: 'd'.repeat(64) } }), undefined);
  }
  assert.equal(report({ text: '长'.repeat(4001) }, undefined, 'command').ask?.[0]?.key, 'receipt-review');
});
