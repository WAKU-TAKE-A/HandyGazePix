import {
  migrateAreaColorToGray,
  migrateInlinePreprocess,
  migrateInlineRois,
  migrateMeanFilterSteps,
  migrateModelUris,
} from './defaults';
import { renameBlockInJob } from './renames';
import type { FlowUnit, Job, SystemDef } from './types';
import { updateUnitById } from './unitTree';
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

/** Locate a unit anywhere in the tree (top level, switch case units,
 * repeat body, and deeper nesting), returning the validation path
 * prefix for it (e.g. job.units[1].cases[0].units[2]). */
function findUnitPath(
  units: FlowUnit[],
  unitId: string,
  prefix: string,
): { unit: FlowUnit; path: string } | null {
  for (const [i, unit] of units.entries()) {
    const path = `${prefix}[${i}]`;
    if (unit.id === unitId) return { unit, path };
    for (const [j, kase] of (unit.cases ?? []).entries()) {
      const found = findUnitPath(kase.units ?? [], unitId, `${path}.cases[${j}].units`);
      if (found) return found;
    }
    if (unit.body) {
      const found = findUnitPath(unit.body, unitId, `${path}.body`);
      if (found) return found;
    }
  }
  return null;
}

export function applyBlockJson(
  system: SystemDef,
  jobs: Job[],
  jobId: string,
  unitId: string,
  next: FlowUnit,
): ApplyBlockJsonResult {
  const job = jobs.find((j) => j.id === jobId);
  if (!job) return { ok: false, error: '対象ジョブがありません' };
  const found = findUnitPath(job.units, unitId, 'job.units');
  if (!found) return { ok: false, error: '対象ブロックがありません' };
  let candidateJob: Job = {
    ...job,
    units: updateUnitById(job.units, unitId, (u) => ({ ...next, id: unitId, name: u.name })),
  };
  if (next.name !== found.unit.name) {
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
  const prefix = found.path;
  const relevant = [
    ...result.errors,
    ...result.needsReassign,
    ...result.warnings.filter((w) => w.code === 'unknown-key'),
  ].filter(
    (issue) =>
      issue.path === prefix ||
      issue.path.startsWith(`${prefix}.`) ||
      issue.path.startsWith(`${prefix}[`) ||
      // A duplicate unit name created by this edit blocks it; a
      // pre-existing duplicate job name (path job.name) does not.
      (issue.code === 'duplicate-name' && issue.path === 'job.units'),
  );
  if (relevant.length) {
    return { ok: false, error: relevant.map((issue) => `${issue.path}: ${issue.message}`).join('\n') };
  }
  return { ok: true, system: migrated.system, jobs: migrated.jobs };
}
