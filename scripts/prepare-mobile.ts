/** Offline conversion. Never rewrite the active deployment or copy account/credential files. */
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { settingsSchema } from '../src/workbench/config.ts';

export function prepareMobile(input: unknown) {
  const next = structuredClone(input) as Record<string, any>;
  delete next.feishu;
  delete next.imLogin;
  if (next.crossChannel) {
    if (next.github) throw new Error('存在两份 GitHub 配置，请先核对轮询设置。');
    next.github = next.crossChannel;
    delete next.crossChannel;
  }
  if (next.octop) {
    delete next.octop.channels;
    delete next.octop.feishuGateway;
  }
  for (const project of next.projects ?? []) {
    delete project.consultationHistory;
    delete project.discussion;
    delete project.trigger;
    for (const item of project.consultations ?? []) delete item.feishu;
    if (project.modelRoutes) project.modelRoutes = project.modelRoutes.filter((row: { purpose: string }) => row.purpose !== 'summary');
    if (project.observeSources) project.observeSources = project.observeSources.filter((source: string) =>
      !['feishu', 'feishu-doc', 'octop'].includes(source));
    for (const resource of project.resources ?? []) {
      delete resource.digest;
      delete resource.feishuTopicRoots;
      delete resource.feishuSubprojectRoots;
      delete resource.shareConsultationResults;
    }
    if (project.resources) project.resources = project.resources.filter((row: { source: string }) =>
      !['feishu', 'feishu-doc'].includes(row.source));
  }
  const parsed = settingsSchema.safeParse(next);
  if (!parsed.success) throw new Error('配置校验未通过，未写入。请检查 ' +
    parsed.error.issues.map(issue => issue.path.join('.') || '工作台根配置').join('、'));
  return next;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , source, target] = process.argv;
  if (!source || !target) throw new Error('请指定原配置和一个尚不存在的新文件。');
  const next = prepareMobile(JSON.parse(await readFile(source, 'utf8')));
  await writeFile(target, JSON.stringify(next, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  console.log('已生成独立配置。原文件、账号和工单未修改。');
}
