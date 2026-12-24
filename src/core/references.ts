import type { FlowUnit, Job, SystemDef } from './types';
import { collectUnits } from './validate';

// Reference analysis for definition deletion (2026-12-24 user
// instruction): a definition that is referenced from anywhere gets no
// delete mark in the selection screens. References are collected from
// every name/id reference path in jobs and system definitions, not by
// substring search over JSON (which both misses id references and
// false-positives on unrelated strings).

export type DefinitionCategory =
  | 'job' | 'source' | 'captureUnit' | 'roi' | 'preprocess' | 'master' | 'model';

/** Map from `${category}:${nameOrId}` to human-readable referrers. */
export type ReferenceMap = Map<string, string[]>;

function add(map: ReferenceMap, category: DefinitionCategory, key: string | undefined, referrer: string) {
  if (!key) return;
  const full = `${category}:${key}`;
  const list = map.get(full) ?? [];
  if (!list.includes(referrer)) list.push(referrer);
  map.set(full, list);
}

/** ROI names referenced inside an expression as `block.ROI名.output`
 * or a bare `ROI名.output` judgement reference. Only names that are
 * actual system ROIs count, so block/output names never false-match. */
function roiNamesInExpression(expr: string | undefined, roiNames: Set<string>): string[] {
  if (!expr) return [];
  const found: string[] = [];
  for (const name of roiNames) {
    if (expr.includes(`.${name}.`) || expr.startsWith(`${name}.`)) found.push(name);
  }
  return found;
}

export function collectReferences(system: SystemDef, jobs: Job[]): ReferenceMap {
  const map: ReferenceMap = new Map();
  const roiNames = new Set((system.rois ?? []).map((r) => r.name));

  // System-internal references.
  for (const cap of system.captureUnits ?? []) {
    add(map, 'source', cap.sourceId, `撮像条件「${cap.name}」`);
    add(map, 'source', cap.sourceName, `撮像条件「${cap.name}」`);
  }
  for (const roi of system.rois ?? []) {
    add(map, 'captureUnit', roi.captureConditionName, `ROI「${roi.name}」`);
    add(map, 'master', roi.masterImageId, `ROI「${roi.name}」`);
    add(map, 'master', roi.masterImageName, `ROI「${roi.name}」`);
  }
  for (const master of system.masterImages ?? []) {
    add(map, 'captureUnit', master.captureConditionName, `マスター画像「${master.name}」`);
    // master.sourceName / sourceId are provenance only: deleting the
    // source does not break the master image, so they do not block.
  }

  // Job references.
  for (const job of jobs) {
    const units = collectUnits(job.units);
    const blockNames = new Set(units.map((u) => u.name));
    const referrer = (unit: FlowUnit) => `ジョブ「${job.name}」ブロック「${unit.name}」`;
    for (const unit of units) {
      const ref = referrer(unit);
      add(map, 'captureUnit', unit.captureUnitName, ref);
      add(map, 'captureUnit', unit.captureUnitId, ref);
      add(map, 'master', unit.masterImageName, ref);
      add(map, 'master', unit.masterImageId, ref);
      add(map, 'preprocess', unit.preprocessRefName, ref);
      add(map, 'model', unit.modelName, ref);
      for (const name of unit.roiRefs ?? []) add(map, 'roi', name, ref);
      // maskInput1/2 name either an earlier mask block or a system
      // ROI; only the ROI reading is a definition reference.
      for (const input of [unit.maskInput1, unit.maskInput2]) {
        if (input && !blockNames.has(input) && roiNames.has(input)) add(map, 'roi', input, ref);
      }
      for (const cond of unit.judgement ?? []) {
        const dot = cond.output?.lastIndexOf('.') ?? -1;
        if (dot > 0) {
          const head = cond.output.slice(0, dot);
          if (roiNames.has(head)) add(map, 'roi', head, ref);
        }
      }
      for (const name of roiNamesInExpression(unit.judgementExpression, roiNames)) add(map, 'roi', name, ref);
      if (unit.kind === 'job-call') {
        // A job referenced by another job's job-call cannot be deleted.
        // Self-reference does not block deleting the job itself.
        const targetName = typeof unit.params?.jobName === 'string' ? unit.params.jobName : undefined;
        const targetId = typeof unit.params?.jobId === 'string' ? unit.params.jobId : undefined;
        if (targetName && targetName !== job.name) add(map, 'job', targetName, ref);
        if (targetId && targetId !== job.id) add(map, 'job', targetId, ref);
      }
      for (const kase of unit.cases ?? []) {
        for (const name of roiNamesInExpression(kase.condition, roiNames)) add(map, 'roi', name, ref);
      }
      const exprParams = [unit.params?.until, unit.params?.expression];
      for (const expr of exprParams) {
        if (typeof expr === 'string') {
          for (const name of roiNamesInExpression(expr, roiNames)) add(map, 'roi', name, ref);
        }
      }
    }
    for (const name of roiNamesInExpression(job.finalJudgementExpression, roiNames)) {
      add(map, 'roi', name, `ジョブ「${job.name}」終了判定式`);
    }
  }
  return map;
}

export function referrersOf(map: ReferenceMap, category: DefinitionCategory, nameOrId: string): string[] {
  return map.get(`${category}:${nameOrId}`) ?? [];
}

export function isReferenced(map: ReferenceMap, category: DefinitionCategory, nameOrId: string): boolean {
  return referrersOf(map, category, nameOrId).length > 0;
}
