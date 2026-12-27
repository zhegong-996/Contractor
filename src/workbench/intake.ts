import type { Trigger } from '../../upstream/superagent/src/core/index.ts';
import { channelCommand, type PlatformActor, type ChannelRef } from './channel-links.ts';
import type { Settings } from './config.ts';
import type { Collaboration } from './collaboration.ts';
import { githubReference, watchGithub, type GitHubConnection } from './github-intake.ts';
export async function openIntake(config: Pick<Settings, 'github'>, collaboration: Collaboration) {
  let githubWatch: ReturnType<typeof watchGithub> | undefined;
    const processChannel = async (text: string, trigger: Trigger, sender: PlatformActor, origin: ChannelRef, project?: string, topic?: string,
      revision?: string) => {
      const action = channelCommand(text);
      if (!action) return;
      if (action.kind === 'proof') {
        collaboration.proveAccount(action.code, sender, trigger.url);
        return;
      }
      const actor = collaboration.channelMember(sender, trigger.at);
      if (!actor) return;
      if (action.kind === 'answer') {
        collaboration.answerDecision(actor, action.id, action.response, trigger);
        return;
      }
      if (!project || collaboration.channelEventSeen(trigger.id)) return;
      let reference: ChannelRef | string | null | undefined;
      if (action.reference) {
        if (/^[0-9a-f]{32}$/.test(action.reference)) reference = action.reference;
        else if (sender.provider === 'github' && action.reference === origin.url) reference = origin;
        else {
          try {
            const scope = collaboration.githubRouteScope(project, actor);
            const match = await githubReference(action.reference, scope.map(item => item.repository));
            const repository = match && new URL(match.url!).pathname.split('/').slice(1, 3).join('/').toLowerCase();
            const target = scope.find(item => item.repository.toLowerCase() === repository);
            reference = match && target ? { ...match, project: target.project } : null;
          }
          catch { reference = null; }
        }
      }
      collaboration.receiveChannel({ project, origin, sender, trigger, agent: action.agent, request: action.request, topic, revision,
      }, reference);
    };
    if (config.github) githubWatch = watchGithub({
      repositories: () => collaboration.githubRepositories(),
      tracksPull: collaboration.tracksPull,
      seen: collaboration.channelEventSeen,
      interval: config.github.githubPollSeconds,
      checkpoint: collaboration.githubCheckpoint,
      refresh: collaboration.refreshGithubEvidence,
      log: message => console.error(message),
      async consume(input) {
        const project = collaboration.githubProject(input.repository.name, input.origin);
        if (!project) return;
        if (collaboration.recordInbound(project.id, 'github', input.trigger, undefined, input.revision,
          !input.note && !input.evidence && channelCommand(input.text)?.kind === 'work')) return;
        if (input.evidence === 'pull') {
          if (collaboration.channelTicket(input.origin)) await collaboration.refreshDelivery(input.origin, project.id);
        } else if (input.evidence === 'issue') {
          if (collaboration.channelTicket(input.origin)) await collaboration.refreshIssue(input.origin, input.repository.name, project);
        } else if (input.note) {
          collaboration.receiveNote({ project: project.id, origin: input.origin, sender: input.sender,
            trigger: input.trigger, agent: '', request: input.text, revision: input.revision });
        } else {
          const topic = project.resources.find(ref => ref.source === 'github' && ref.externalId.toLowerCase() === input.repository.name.toLowerCase())?.topic;
          await processChannel(input.text, input.trigger, input.sender, input.origin, project.id, topic, input.revision);
        }
      },
    });
  return {
      github(repositories?: string[]): GitHubConnection[] {
        return githubWatch?.status(repositories) ?? (repositories ?? []).map(repository => ({ repository, state: 'disabled' }));
      },
    async close() { await githubWatch?.close(); },
  };
}
