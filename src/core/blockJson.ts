import {
  migrateAreaColorToGray,
  migrateInlinePreprocess,
  migrateInlineRois,
  migrateMeanFilterSteps,
  migrateModelUris,
} from './defaults';
import { renameBlockInJob } from './renames';
import type { FlowUnit, Job, SystemDef } from './types';
import { validateJob } from './validate';

// Block JSON mode apply: the edited block goes through the same
// migration + validation as an import. Abolished forms migrate
// (inline ROI/preprocess, mean steps, area-color, model URIs --
// possibly creating system definitions, which is why this returns
// the whole system/jobs); unknown keys, out-of-range values and
// broken references in the edited block are rejected with reasons
// and nothing is committed. Pre-existing problems in other blocks
// do not block editing this one.

export type ApplyBlockJsonResult =
  | { ok: true; system: SystemDef; jobs: Job[] }
  | { ok: false; error: string };

export function applyBlockJson(
  system: SystemDef,
  jobs: Job[],
  jobId: string,
  unitId: string,
  next: FlowUnit,
): ApplyBlockJsonResult {
  const job = jobs.find((j) => j.id === jobId);
  if (!job) return { ok: false, error: '対象ジョブがありません' };
  const index = job.units.findIndex((u) => u.id === unitId);
  if (index < 0) return { ok: false, error: '対象ブロックがありません' };
  let candidateJob: Job = {
    ...job,
    units: job.units.map((u) => (u.id === unitId ? { ...next, id: unitId, name: u.name } : u)),
  };
  if (next.name !== job.units[index].name) {
    candidateJob = renameBlockInJob(candidateJob, unitId, next.name);
  }
  let migrated = migrateInlinePreprocess(system, jobs.map((j) => (j.id === jobId ? candidateJob : j)));
  migrated = migrateInlineRois(migrated.system, migrated.jobs);
  migrated = migrateMeanFilterSteps(migrated.system, migrated.jobs);
  {
    const ac = migrateAreaColorToGray(migrated.system, migrated.jobs);
    migrated = { system: ac.system, jobs: ac.jobs };
  }
  {
    const mm = migrateModelUris(migrated.system, migrated.jobs);
    migrated = { system: mm.system, jobs: mm.jobs };
  }
  const migratedJob = migrated.jobs.find((j) => j.id === jobId) ?? candidateJob;
  const result = validateJob(migratedJob, { system: migrated.system, jobs: migrated.jobs });
  const prefix = `job.units[${index}]`;
  const relevant = [
    ...result.errors,
    ...result.needsReassign,
    ...result.warnings.filter((w) => w.code === 'unknown-key'),
  ].filter(
    (issue) =>
      issue.path === prefix ||
      issue.path.startsWith(`${prefix}.`) ||
      issue.path.startsWith(`${prefix}[`) ||
      issue.code === 'duplicate-name',
  );
  if (relevant.length) {
    return { ok: false, error: relevant.map((issue) => `${issue.path}: ${issue.message}`).join('\n') };
  }
  return { ok: true, system: migrated.system, jobs: migrated.jobs };
}
