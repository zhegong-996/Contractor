import { digestSchedule } from './execution/cron.ts';
import type { SuperAgentStore } from '../superagent-ports.ts';
import type { Project } from './config.ts';

export type RoutineAction =
  | { kind: 'ticket'; title: string; request: string; topic?: string; agent?: string }
  | { kind: 'consultation'; topic: string; text: string; agent: string }
  | { kind: 'next-version'; ticket: string; reason: string };

// Project and routine IDs cannot contain '/'. Older workbenches used only the routine ID.
export const routineKey = (project: string, routine: string) => project + '/' + routine;

export function openRoutines(store: Pick<SuperAgentStore, 'db'>) {
  store.db.exec(`
    CREATE TABLE IF NOT EXISTS workbench_routine_runs (
      routine TEXT NOT NULL, occurrence INTEGER NOT NULL, at TEXT NOT NULL,
      PRIMARY KEY (routine, occurrence)
    );
  `);
  const due = (routine: NonNullable<Project['routines']>[number], now: number) => {
    try {
      const schedule = digestSchedule(routine.cron);
      const latest = schedule.latest(now);
      if (latest === undefined || latest > now || now - latest > 2 * 24 * 60 * 60_000) return undefined;
      return latest;
    } catch { return undefined; }
  };
  // Recover the owner of old receipts from the audit trail. Keep ambiguous receipts
  // unassigned so a restart cannot repeat a job, or expose it in another project's history.
  if (store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workbench_audit'").get()
    && store.db.prepare("SELECT 1 FROM workbench_routine_runs WHERE instr(routine, '/')=0").get()) {
    store.db.exec(`
      INSERT OR IGNORE INTO workbench_routine_runs(routine, occurrence, at)
      SELECT MIN(a.ticket) || '/' || r.routine, r.occurrence, r.at
      FROM workbench_audit a JOIN workbench_routine_runs r
        ON r.routine=json_extract(a.value,'$.routine') AND r.occurrence=json_extract(a.value,'$.occurrence')
      WHERE a.kind='routine.ran' AND json_valid(a.value) AND instr(r.routine, '/')=0
      GROUP BY r.routine, r.occurrence HAVING COUNT(DISTINCT a.ticket)=1;
    `);
  }
  const recorded = store.db.prepare('SELECT 1 FROM workbench_routine_runs WHERE routine=? AND occurrence=?');
  const ran = (project: string, routine: string, occurrence: number) => {
    if (recorded.get(routineKey(project, routine), occurrence)) return true;
    if (!recorded.get(routine, occurrence)) return false;
    return !store.db.prepare("SELECT 1 FROM workbench_routine_runs WHERE occurrence=? AND routine GLOB ?")
      .get(occurrence, '*/' + routine);
  };
  const mark = (project: string, routine: string, occurrence: number) => store.db.prepare(
    'INSERT OR IGNORE INTO workbench_routine_runs(routine, occurrence, at) VALUES (?,?,?)',
  ).run(routineKey(project, routine), occurrence, new Date().toISOString());
  return { due, ran, mark };
}
