import type { Review } from './iterations.ts';
import type { KnowledgeRef, SourceVersion } from './knowledge.ts';
import type { Output } from './work-types.ts';

type Citation = KnowledgeRef & { title: string; source?: SourceVersion };
type Evidence = {
  child: string; duty: string; url?: string; output: Output; accepted: Review; citations: Citation[];
};

/** Only called with a readable, authorized child. The short preview is never the evidence. */
export function acceptedChildEvidence({ child, duty, url, output, accepted, citations }: Evidence) {
  if (accepted.kind !== 'accepted' || accepted.revision !== output.revision
    || accepted.version !== (output.version ?? 1) || !output.text.trim()) return;
  const checks = accepted.product;
  const proof = checks?.execution?.proof;
  const files = proof?.captures && proof.head === accepted.commit && checks?.head === proof.head
    ? proof.cases.flatMap(row => (['screenshot', 'recording'] as const).map(kind => ({
        case: row.id, kind, check: proof.checkId, head: proof.head,
        // Resolve through the normal authenticated, revision-scoped endpoint. No blobs or signed URLs in a prompt.
        href: '/api/ticket/' + encodeURIComponent(child) + '/product-capture?' + new URLSearchParams({
          revision: output.revision, check: String(proof.checkId), case: row.id, kind,
        }),
      }))) : [];
  return {
    child, function: duty, version: accepted.version, revision: output.revision, commit: accepted.commit, url,
    acceptedBy: accepted.actor, acceptedAt: accepted.at,
    summary: Array.from(output.text.split(/\r?\n/, 1)[0]!).slice(0, 160).join(''),
    body: output.text, truncated: false, attachments: files,
    citations: citations.map(({ id, revision, title, source }) =>
      ({ id, revision, title, ...(source && { original: { revision: source.revision, url: source.url } }) })),
    checks: checks?.cases.map(({ id, kind, state, title }) => ({ id, kind, state, title })),
  };
}
