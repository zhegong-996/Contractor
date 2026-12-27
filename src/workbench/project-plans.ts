import { z } from 'zod';
import type { SuperAgentStore } from '../superagent-ports.ts';
import { goalSchema, routineSchema, type Project } from './config.ts';
import { WorkbenchError } from './errors.ts';
import { digest } from './knowledge.ts';
import { routineKey } from './routines.ts';

export const projectPlansSchema = z.object({
  revision: z.string().min(1),
  goals: z.array(goalSchema),
  routines: z.array(routineSchema),
}).strict();
export type ProjectPlans = z.infer<typeof projectPlansSchema>;

export function openProjectPlans(store: Pick<SuperAgentStore, 'db'>, projects: Project[]) {
  store.db.exec('CREATE TABLE IF NOT EXISTS workbench_project_plans (project TEXT PRIMARY KEY, value TEXT NOT NULL);');
  store.db.exec(`CREATE TABLE IF NOT EXISTS workbench_routine_activation (
    project TEXT NOT NULL, routine TEXT NOT NULL, enabled_after INTEGER NOT NULL,
    PRIMARY KEY(project, routine))`);
  const activation = store.db.prepare('SELECT enabled_after FROM workbench_routine_activation WHERE project=? AND routine=?');
  const activeAt = (project: Project, routine: Project['routines'][number], occurrence: number) =>
    !routine.paused && occurrence > Number(activation.get(project.id, routine.id)?.enabled_after ?? 0);
  for (const project of projects) {
    const row = store.db.prepare('SELECT value FROM workbench_project_plans WHERE project=?').get(project.id);
    if (!row) continue;
    try {
      const plans = projectPlansSchema.parse(JSON.parse(String(row.value)));
      Object.assign(project, { goals: plans.goals, routines: plans.routines });
    } catch { /* 保留配置中的默认值 */ }
  }
  const current = (project: Project): ProjectPlans => ({
    revision: digest({ goals: project.goals, routines: project.routines }),
    goals: project.goals, routines: project.routines,
  });
  const save = (project: Project, plans: ProjectPlans) => {
    // The scheduler catches up after downtime. Never charge a newly created,
    // edited or resumed plan for an occurrence before its operator saved it.
    const now = Date.now();
    const existing = new Map(project.routines.map(row => [row.id, row]));
    for (const routine of plans.routines) {
      const prior = routineSchema.safeParse(existing.get(routine.id));
      if (!routine.paused && (!prior.success || digest(prior.data) !== digest(routine)))
        store.db.prepare('INSERT OR REPLACE INTO workbench_routine_activation VALUES (?,?,?)').run(project.id, routine.id, now);
      existing.delete(routine.id);
    }
    for (const id of existing.keys())
      store.db.prepare('DELETE FROM workbench_routine_activation WHERE project=? AND routine=?').run(project.id, id);
    store.db.prepare('INSERT OR REPLACE INTO workbench_project_plans VALUES (?,?)')
      .run(project.id, JSON.stringify({ revision: plans.revision, goals: plans.goals, routines: plans.routines }));
    Object.assign(project, { goals: plans.goals, routines: plans.routines });
  };
  const runs = (project: Project) => store.db.prepare(
    'SELECT routine, MAX(occurrence) AS last, MAX(at) AS at FROM workbench_routine_runs WHERE routine IN ('
    + project.routines.map(() => '?').join(',') + ') GROUP BY routine').all(...project.routines.map(routine => routineKey(project.id, routine.id)))
    .map(row => ({ routine: String(row.routine).slice(project.id.length + 1), last: Number(row.last), at: String(row.at) }));
  const assert = (actor: string, project: Project, input: ProjectPlans, known: ProjectPlans) => {
    if (known.revision !== input.revision) throw new WorkbenchError('目标或例行任务已被更新，请刷新后重试。', 409);
    if (new Set(input.goals.map(goal => goal.id)).size !== input.goals.length
      || new Set(input.routines.map(routine => routine.id)).size !== input.routines.length)
      throw new WorkbenchError('目标或例行任务标识重复。', 409);
    const existing = new Map(known.routines.map(row => [row.id, row]));
    for (const routine of input.routines) {
      const prior = existing.get(routine.id);
      // Allow keeping the old identity on an inert plan. It cannot become the
      // owner of a new plan or authorize any execution, even with a stale form.
      if (!project.members.includes(routine.actor) && !(routine.paused && prior?.actor === routine.actor))
        throw new WorkbenchError('原执行成员已无执行权限，请暂停该任务或更换执行成员。', 409);
      const action = routine.action;
      if (action.kind === 'consultation') {
        const agents = project.consultations?.find(item => item.topic === action.topic)?.agents ?? [];
        if (!project.topics.some(topic => topic.id === action.topic) || (!routine.paused && !agents.some(row => row.agent === action.agent)))
          throw new WorkbenchError('例行咨询须使用已配置主题咨询中的 Agent。', 409);
      } else if (action.kind === 'ticket') {
        if (action.topic && !project.topics.some(topic => topic.id === action.topic))
          throw new WorkbenchError('例行工单的主题须属于当前项目。', 409);
      }
    }
  };
  const next = (project: Project, plans: ProjectPlans): ProjectPlans => ({
    ...plans, revision: digest({ goals: plans.goals, routines: plans.routines }),
  });
  function pauseForMember(project: Project, member: string) {
    const stopped = project.routines.filter(row => row.actor === member && !row.paused);
    if (!stopped.length) return [];
    const plans = current(project);
    const routines = plans.routines.map(row => row.actor === member ? { ...row, paused: true } : row);
    save(project, next(project, { ...plans, routines }));
    return stopped.map(row => row.id);
  }
  return { current, save, runs, assert, next, activeAt, pauseForMember };
}
