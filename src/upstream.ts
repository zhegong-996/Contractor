import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from './config.ts';
import type { Trigger } from '../upstream/superagent/src/core/index.ts';
// Dynamic package boundaries avoid typechecking DSH's unrelated host/peer APIs.
// The code executed here is still the pinned, unmodified upstream source.
const moduleAt = (file: string) => import(pathToFileURL(path.join(root, 'upstream', file)).href);
const github = await moduleAt('superagent/src/sources/github-trigger.ts');
export type NativeTrigger = { id: string; human: boolean; addressed?: string; actor: { id: string }; text: string; meta: Record<string, unknown> };
type GithubMessage = { user: { login: string; type?: string }; id: number; body: string; created_at: string; updated_at: string; html_url: string };
export const githubIssueTrigger: (issue: GithubMessage & { number: number; title: string }, agent: string) => Trigger = github.issueTrigger;
export const githubPullTrigger: typeof githubIssueTrigger = github.pullTrigger;
export const githubCommentTrigger: (message: GithubMessage, ref: { number: number; isPr: boolean }, kind: 'conversation' | 'inline', agent: string) => Trigger = github.commentTrigger;
export const githubAddress: (url: string, repository: string) => { number: number; pr: boolean; discussion?: number } | undefined = github.githubAddress;
