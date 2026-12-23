import { connectCapabilities, type PluginProfile } from './capabilities.ts';
import { inspectBranch, inspectCheckAnnotations, inspectChangedFiles, inspectCommitChecks, inspectIssue, inspectPull } from './github-delivery.ts';
import { inspectProductVerification } from './github-product-verification.ts';
import { readKnowledgeSource } from './knowledge-sources.ts';
import { memoryProviders } from './memory-providers.ts';
import { FigmaSources } from './figma-source.ts';
import { octopReportedModel, prepareOctop } from './octop-bridge.ts';
import { readSkillManifest } from './skill-manifest.ts';
import { textAssistant } from './plugins/assistant-model.ts';
import { assistantContext } from './plugins/assistant-context.ts';
import type { Settings } from './config.ts';

export function platformPlugins({ octop, plugins }: Settings, profile: PluginProfile = {}) {
  const figma = new FigmaSources();
  const memory = memoryProviders[plugins?.memory ?? (octop ? 'octop' : 'native')](octop);
  return connectCapabilities({
    assistant: { id: 'text-completions', api: 1, service: textAssistant() },
    assistantHarness: { id: 'scoped-assistant-context', api: 1, service: assistantContext },
    delivery: { id: 'github-actions', api: 1,
      service: { inspectCheckAnnotations, inspectChangedFiles, inspectPull, inspectBranch, inspectIssue, inspectCommitChecks, inspectProductVerification } },
    sources: { id: 'project-sources', api: 1,
      service: { figma, read: connection => readKnowledgeSource(connection, undefined, figma) } },
    memory,
    expert: { id: 'deepseek-readonly', api: 1,
      service: { prepare: prepareOctop, modelReceipt: octopReportedModel, readSkill: readSkillManifest } },
  }, profile);
}
