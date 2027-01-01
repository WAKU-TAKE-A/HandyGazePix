import type { FlowUnit, Job, SystemDef } from './types';
import { collectExecutedUnits } from './unitTree';
import { jobRefsOfUnit } from './jobRefs';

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
 * or a bare `ROI名.output` judgement reference (including after
 * `and` / `or` / parentheses, which the old startsWith check
 * missed). Identifier chains are scanned with string literals
 * removed; only the first segment (bare) or second segment
 * (block-qualified) can be an ROI, and only names that are actual
 * system ROIs count, so block/output names never false-match. */
function roiNamesInExpression(expr: string | undefined, roiNames: Set<string>): string[] {
  if (!expr) return [];
  const stripped = expr.replace(/"[^"]*"|'[^']*'/g, '""');
  const found: string[] = [];
  const re = /([A-Za-z_ぁ-んァ-ヶ一-龯々ー][\wぁ-んァ-ヶ一-龯々ー]*(?:\.[A-Za-z_ぁ-んァ-ヶ一-龯々ー][\wぁ-んァ-ヶ一-龯々ー]*)+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripped)) !== null) {
    const segments = m[1].split('.');
    if (roiNames.has(segments[0]) && !found.includes(segments[0])) found.push(segments[0]);
    if (segments.length > 2 && roiNames.has(segments[1]) && !found.includes(segments[1])) {
      found.push(segments[1]);
    }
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
    // Only references that can execute block deletion: a reference
    // inside the dead body/units of a job-specified repeat or switch
    // case never runs, so it must not keep a definition undeletable.
    const units = collectExecutedUnits(job.units);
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
        if (typeof cond.output === 'string') {
          const segments = cond.output.split('.');
          if (segments.length > 1 && roiNames.has(segments[0])) add(map, 'roi', segments[0], ref);
          else if (segments.length > 2 && roiNames.has(segments[1])) add(map, 'roi', segments[1], ref);
        }
      }
      for (const name of roiNamesInExpression(unit.judgementExpression, roiNames)) add(map, 'roi', name, ref);
      // A job referenced by another job's job-call / repeat / switch cannot
      // be deleted. Self-reference does not block deleting the job itself.
      for (const target of jobRefsOfUnit(unit)) {
        if (target.jobName && target.jobName !== job.name) add(map, 'job', target.jobName, ref);
        if (target.jobId && target.jobId !== job.id) add(map, 'job', target.jobId, ref);
      }
      for (const kase of unit.cases ?? []) {
        for (const name of roiNamesInExpression(kase.condition, roiNames)) add(map, 'roi', name, ref);
        for (const t of kase.transitions ?? []) {
          for (const name of roiNamesInExpression(t.condition, roiNames)) add(map, 'roi', name, ref);
        }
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
