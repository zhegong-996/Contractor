import path from 'node:path';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import type { OutboundMessage, Repositories } from '../upstream/superagent/src/core/index.ts';
import { root } from './config.ts';

export type SuperAgentStore = Repositories & {
  db: DatabaseSync;
  close(): void;
  afterCommit(action: () => void): void;
  replyStatus(id: string): 'pending' | 'sent' | 'dropped' | undefined;
  receipts: {
    add(message: OutboundMessage): boolean;
    get(id: string): OutboundMessage | undefined;
    settle(message: OutboundMessage, outcome: 'sent' | 'channelGone'): void;
    withdraw(id: string): boolean;
  };
};

interface EffectPayloads {
  assessment: { triggerId: string };
  delivery: { ticketId: string; assignmentId?: string };
  reply: Record<string, never>;
}
export interface SuperAgentEffects {
  enqueue<K extends keyof EffectPayloads>(kind: K, key: string, payload: EffectPayloads[K]): void;
  handle<K extends keyof EffectPayloads>(kind: K, run: (payload: EffectPayloads[K], key: string) => Promise<void>, options?: { ordered?: boolean }): void;
  start(): void;
  kick(): void;
  drain(): Promise<void>;
}

// Only replace the pinned Store's legacy migration host and the policy's CLI host.
// Scope the resolver to the exact import edge, then remove it even on failure.
async function loadCoreModule(entry: 'app/store.ts' | 'policy.ts') {
  const moduleURL = (name: string) => pathToFileURL(path.join(root, 'upstream/superagent/src', name)).href;
  // Store itself imports policy, so both edges must be covered on a cold start.
  const dependencies = new Map([
    [moduleURL('app/store.ts'), './migration.ts'],
    [moduleURL('policy.ts'), './infra/environment.ts'],
  ]);
  const runtime = new URL('./superagent-runtime.mjs', import.meta.url);
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL && dependencies.get(context.parentURL) === specifier)
        return { url: runtime.href, shortCircuit: true };
      return next(specifier, context);
    },
  });
  try { return await import(moduleURL(entry)); }
  finally { hook.deregister(); }
}

export async function openSuperAgentStore(file: string): Promise<SuperAgentStore> {
  const { Store, SCHEMA_VERSION } = await loadCoreModule('app/store.ts');
  if (SCHEMA_VERSION !== 11) throw new Error('请核对 Super-agent 的账本版本。');
  return new Store(file);
}

export function openSuperAgentPolicy() {
  return loadCoreModule('policy.ts');
}

export async function openSuperAgentEffects(store: SuperAgentStore): Promise<SuperAgentEffects> {
  const source = path.join(root, 'upstream/superagent/src');
  const { Effects } = await import(pathToFileURL(path.join(source, 'app/effects.ts')).href);
  const { HealthBoard } = await import(pathToFileURL(path.join(source, 'infra/health.ts')).href);
  return new Effects(store, new HealthBoard());
}
