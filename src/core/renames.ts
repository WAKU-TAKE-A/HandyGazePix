import type { FlowUnit, Job, SystemDef } from './types';

// Rename propagation (invariants §2): a rename follows every reference
// path, and expression rewriting is identifier-unit -- a name that is
// only the tail of another identifier, or text inside a string
// literal, is never rewritten. The old GUI code did split/join on
// `${old}.` (rewriting 別名検査001 when renaming 検査001, and string
// literals) and missed several fields (until, targetBlockNames in
// some paths, job-call jobName, masterImageName, judgement outputs).
// All rename entry points live here so GUI, migration and tests share
// one implementation. Inputs are not mutated.

const IDENT_START = /[A-Za-z_ぁ-んァ-ヶ一-龯々ー]/;
const IDENT_CHAR = /[A-Za-z0-9_ぁ-んァ-ヶ一-龯々ー]/;

export type ExpressionRenameMode =
  /** Block name: first segment of a dotted chain (ブロック.判定,
   * ブロック.ROI.出力). A same-named field after a dot is not it. */
  | 'block'
  /** ROI name: bare first segment (ROI.出力, judgement expression) or
   * second segment (ブロック.ROI.出力). A trailing field is not it. */
  | 'roi';

/** Rename one identifier in an expression, identifier-unit and
 * string-literal-safe. */
export function renameInExpression(
  expr: string | undefined,
  oldName: string,
  newName: string,
  mode: ExpressionRenameMode,
): string | undefined {
  if (!expr || !oldName || oldName === newName) return expr;
  let out = '';
  let i = 0;
  // Previous significant (non-space) emitted character / token kind,
  // to tell chain segments apart.
  let prevChar = '';
  let prevWasIdent = false;
  let prevIdentSegment = -1;
  while (i < expr.length) {
    const ch = expr[i];
    if (ch === '"' || ch === "'") {
      const end = expr.indexOf(ch, i + 1);
      const stop = end === -1 ? expr.length : end + 1;
      out += expr.slice(i, stop);
      prevChar = ch;
      prevWasIdent = false;
      i = stop;
      continue;
    }
    if (IDENT_START.test(ch)) {
      let j = i + 1;
      while (j < expr.length && IDENT_CHAR.test(expr[j])) j++;
      const ident = expr.slice(i, j);
      // Next significant character after this identifier.
      let k = j;
      while (k < expr.length && expr[k] === ' ') k++;
      const nextChar = k < expr.length ? expr[k] : '';
      const segment = prevChar === '.' && prevWasIdent ? prevIdentSegment + 1 : 0;
      const isFirstSegment = segment === 0;
      const isSecondSegment = segment === 1;
      const followedByDot = nextChar === '.';
      const hit =
        ident === oldName &&
        (mode === 'block'
          ? isFirstSegment && followedByDot
          : (isFirstSegment || isSecondSegment) && followedByDot);
      out += hit ? newName : ident;
      prevChar = ident[ident.length - 1];
      prevWasIdent = true;
      prevIdentSegment = segment;
      i = j;
      continue;
    }
    out += ch;
    if (ch !== ' ') {
      prevChar = ch;
      if (ch !== '.') prevWasIdent = false;
      // For '.', prevWasIdent keeps describing the segment before it.
    }
    i++;
  }
  return out;
}

function mapUnits(units: FlowUnit[], fn: (u: FlowUnit) => FlowUnit): FlowUnit[] {
  return units.map((u0) => {
    let u = fn({ ...u0 });
    if (u.body) u = { ...u, body: mapUnits(u.body, fn) };
    if (u.cases) u = { ...u, cases: u.cases.map((c) => ({ ...c, units: mapUnits(c.units ?? [], fn) })) };
    return u;
  });
}

function collectNames(units: FlowUnit[]): Set<string> {
  const names = new Set<string>();
  const walk = (list: FlowUnit[]) => {
    for (const u of list) {
      names.add(u.name);
      walk(u.body ?? []);
      for (const c of u.cases ?? []) walk(c.units ?? []);
    }
  };
  walk(units);
  return names;
}

function renameExprFields(
  u: FlowUnit,
  oldName: string,
  newName: string,
  mode: ExpressionRenameMode,
): FlowUnit {
  const next: FlowUnit = {
    ...u,
    judgementExpression: renameInExpression(u.judgementExpression, oldName, newName, mode),
    cases: u.cases?.map((c) => ({
      ...c,
      condition: renameInExpression(c.condition, oldName, newName, mode),
      transitions: c.transitions?.map((t) => ({
        ...t,
        condition: renameInExpression(t.condition, oldName, newName, mode),
      })),
    })),
  };
  if (u.params && typeof u.params === 'object') {
    const params = { ...u.params };
    if (typeof params.until === 'string') {
      params.until = renameInExpression(params.until, oldName, newName, mode);
    }
    if (typeof params.expression === 'string') {
      // Arithmetic assignment RHS may reference blocks / ROIs; the
      // assignment target (job.変数) is a different namespace and is
      // left alone by the segment rules for both modes.
      params.expression = params.expression
        .split('\n')
        .map((line) => {
          const eq = line.indexOf('=');
          if (eq === -1) return renameInExpression(line, oldName, newName, mode) ?? line;
          // '==' / '>=' / '<=' / '!=' are comparisons, not assignment.
          if (line[eq + 1] === '=' || line[eq - 1] === '>' || line[eq - 1] === '<' || line[eq - 1] === '!') {
            return renameInExpression(line, oldName, newName, mode) ?? line;
          }
          return line.slice(0, eq + 1) + (renameInExpression(line.slice(eq + 1), oldName, newName, mode) ?? '');
        })
        .join('\n');
    }
    next.params = params;
  }
  return next;
}

/** Rename a block inside one job; every in-job reference follows:
 * captureBlockName, roiBlockName, targetBlockNames, mask inputs,
 * maskBlockNames, judgement / switch / until / arithmetic
 * expressions and the final judgement expression. */
export function renameBlockInJob(job: Job, unitId: string, newName: string): Job {
  let oldName: string | undefined;
  const find = (units: FlowUnit[]) => {
    for (const u of units) {
      if (u.id === unitId) oldName = u.name;
      find(u.body ?? []);
      for (const c of u.cases ?? []) find(c.units ?? []);
    }
  };
  find(job.units);
  if (oldName === undefined || oldName === newName) return job;
  const old = oldName;
  const units = mapUnits(job.units, (u) => {
    if (u.id === unitId) return renameExprFields({ ...u, name: newName }, old, newName, 'block');
    let next: FlowUnit = {
      ...u,
      captureBlockName: old !== '' && u.captureBlockName === old ? newName : u.captureBlockName,
      roiBlockName: old !== '' && u.roiBlockName === old ? newName : u.roiBlockName,
      targetBlockNames: u.targetBlockNames?.map((n) => (old !== '' && n === old ? newName : n)),
      maskInput1: old !== '' && u.maskInput1 === old ? newName : u.maskInput1,
      maskInput2: old !== '' && u.maskInput2 === old ? newName : u.maskInput2,
      maskBlockNames: u.maskBlockNames?.map((n) => (old !== '' && n === old ? newName : n)),
    };
    next = renameExprFields(next, old, newName, 'block');
    return next;
  });
  return {
    ...job,
    units,
    finalJudgementExpression:
      renameInExpression(job.finalJudgementExpression, old, newName, 'block') ??
      job.finalJudgementExpression,
  };
}

/** Decide what leaving the (uncontrolled) job-name field means.
 * An empty / whitespace-only edit is not a rename: the field must
 * show the current name again (`restore`), because an uncontrolled
 * TextInput otherwise keeps displaying the blank the user typed
 * even though the job was never renamed. */
export function decideJobNameEdit(
  currentName: string,
  editedText: string,
): { kind: 'rename'; name: string } | { kind: 'restore' | 'unchanged'; name: string } {
  if (!editedText.trim()) return { kind: 'restore', name: currentName };
  if (editedText === currentName) return { kind: 'unchanged', name: currentName };
  return { kind: 'rename', name: editedText };
}

/** Rename a job; references by name follow (job-call and repeat
 * params.jobName, switch/state-machine cases[].jobName). Name-first, like
 * resolution: when a reference carries a jobName, only a name match
 * follows -- a stale jobId next to a different name must not rewrite
 * that reference to the renamed job. The id is followed only for a
 * legacy job-call that has no jobName at all (healed to the new
 * name); a repeat's jobId is never read at runtime, so healing it
 * into a jobName would silently switch the repeat to job mode.
 * An empty new name is an editing intermediate state, not a rename:
 * nothing changes, so clearing the name field cannot wipe every
 * reference to '' and lose them. */
export function renameJob(jobs: Job[], jobId: string, newName: string): Job[] {
  const target = jobs.find((j) => j.id === jobId);
  if (!target || target.name === newName || !newName.trim()) return jobs;
  const old = target.name;
  return jobs.map((job) => {
    const renamed = job.id === jobId ? { ...job, name: newName } : job;
    return {
      ...renamed,
      units: mapUnits(renamed.units, (u) => {
        let next = u;
        if ((u.kind === 'job-call' || u.kind === 'repeat') && u.params) {
          const refName = typeof u.params.jobName === 'string' ? u.params.jobName : '';
          const follow = refName.trim()
            ? old !== '' && refName === old
            : u.kind === 'job-call' && u.params.jobId === jobId;
          if (follow) {
            next = { ...next, params: { ...u.params, jobName: newName, ...(u.kind === 'job-call' ? { jobId } : {}) } };
          }
        }
        if ((u.kind === 'switch' || u.kind === 'state-machine') && u.cases?.some((c) => old !== '' && c.jobName === old)) {
          next = { ...next, cases: u.cases.map((c) => (old !== '' && c.jobName === old ? { ...c, jobName: newName } : c)) };
        }
        return next;
      }),
    };
  });
}

/** Rename a master image; block and ROI masterImageName follow.
 * References carrying the master's id are healed to the new name. */
export function renameMasterImage(
  system: SystemDef,
  jobs: Job[],
  masterId: string,
  newName: string,
): { system: SystemDef; jobs: Job[] } {
  const master = (system.masterImages ?? []).find((m) => m.id === masterId);
  if (!master || master.name === newName) return { system, jobs };
  const old = master.name;
  const follow = (name?: string, id?: string) =>
    (old !== '' && name === old) || id === masterId ? newName : name;
  return {
    system: {
      ...system,
      masterImages: (system.masterImages ?? []).map((m) =>
        m.id === masterId ? { ...m, name: newName } : m,
      ),
      rois: system.rois.map((r) =>
        (old !== '' && r.masterImageName === old) || r.masterImageId === masterId
          ? { ...r, masterImageName: follow(r.masterImageName, r.masterImageId), masterImageId: masterId }
          : r,
      ),
    },
    jobs: jobs.map((job) => ({
      ...job,
      units: mapUnits(job.units, (u) =>
        (old !== '' && u.masterImageName === old) || u.masterImageId === masterId
          ? { ...u, masterImageName: newName, masterImageId: masterId }
          : u,
      ),
    })),
  };
}

/** Rename a system ROI; roiRefs, mask inputs (when they mean the ROI,
 * not a same-named block), judgement outputs (ROI.出力), bare and
 * block-qualified expression references, until and the final
 * expression follow. */
export function renameRoi(
  system: SystemDef,
  jobs: Job[],
  roiId: string,
  newName: string,
): { system: SystemDef; jobs: Job[] } {
  const roi = system.rois.find((r) => r.id === roiId);
  if (!roi || roi.name === newName) return { system, jobs };
  const old = roi.name;
  return {
    system: {
      ...system,
      rois: system.rois.map((r) => (r.id === roiId ? { ...r, name: newName } : r)),
    },
    jobs: jobs.map((job) => {
      const blockNames = collectNames(job.units);
      const maskMeansRoi = !blockNames.has(old);
      const units = mapUnits(job.units, (u) => {
        let next: FlowUnit = {
          ...u,
          roiRefs: u.roiRefs?.map((n) => (old !== '' && n === old ? newName : n)),
          maskInput1: maskMeansRoi && old !== '' && u.maskInput1 === old ? newName : u.maskInput1,
          maskInput2: maskMeansRoi && old !== '' && u.maskInput2 === old ? newName : u.maskInput2,
          judgement: u.judgement?.map((cond) =>
            old !== '' && typeof cond.output === 'string' && cond.output.startsWith(`${old}.`)
              ? { ...cond, output: `${newName}.${cond.output.slice(old.length + 1)}` }
              : cond,
          ),
        };
        next = renameExprFields(next, old, newName, 'roi');
        return next;
      });
      return {
        ...job,
        units,
        finalJudgementExpression:
          renameInExpression(job.finalJudgementExpression, old, newName, 'roi') ??
          job.finalJudgementExpression,
      };
    }),
  };
}

/** Rename a capture condition; capture blocks (name and id healed),
 * ROI / master captureConditionName and template provenance follow. */
export function renameCaptureUnit(
  system: SystemDef,
  jobs: Job[],
  captureUnitId: string,
  newName: string,
): { system: SystemDef; jobs: Job[] } {
  const cap = system.captureUnits.find((c) => c.id === captureUnitId);
  if (!cap || cap.name === newName) return { system, jobs };
  const old = cap.name;
  return {
    system: {
      ...system,
      captureUnits: system.captureUnits.map((c) =>
        c.id === captureUnitId ? { ...c, name: newName } : c,
      ),
      rois: system.rois.map((r) =>
        old !== '' && r.captureConditionName === old ? { ...r, captureConditionName: newName } : r,
      ),
      masterImages: (system.masterImages ?? []).map((m) =>
        old !== '' && m.captureConditionName === old ? { ...m, captureConditionName: newName } : m,
      ),
      models: (system.models ?? []).map((m) =>
        old !== '' && m.templateSource?.captureConditionName === old
          ? { ...m, templateSource: { ...m.templateSource, captureConditionName: newName } }
          : m,
      ),
    },
    jobs: jobs.map((job) => ({
      ...job,
      units: mapUnits(job.units, (u) =>
        (old !== '' && u.captureUnitName === old) || u.captureUnitId === captureUnitId
          ? { ...u, captureUnitName: newName, captureUnitId }
          : u,
      ),
    })),
  };
}

/** Rename an image source; capture conditions follow by name or id
 * (both healed), master / template provenance names follow. */
export function renameImageSource(system: SystemDef, sourceId: string, newName: string): SystemDef {
  const source = system.sources.find((s) => s.id === sourceId);
  if (!source || source.name === newName) return system;
  const old = source.name;
  return {
    ...system,
    sources: system.sources.map((s) => (s.id === sourceId ? { ...s, name: newName } : s)),
    captureUnits: system.captureUnits.map((c) =>
      (old !== '' && c.sourceName === old) || c.sourceId === sourceId
        ? { ...c, sourceName: newName, sourceId }
        : c,
    ),
    masterImages: (system.masterImages ?? []).map((m) =>
      (old !== '' && m.sourceName === old) || m.sourceId === sourceId
        ? { ...m, sourceName: newName, sourceId }
        : m,
    ),
    models: (system.models ?? []).map((m) =>
      old !== '' && m.templateSource?.sourceName === old
        ? { ...m, templateSource: { ...m.templateSource, sourceName: newName } }
        : m,
    ),
  };
}

/** Rename a system preprocess definition; block references follow. */
export function renamePreprocessDef(
  system: SystemDef,
  jobs: Job[],
  defId: string,
  newName: string,
): { system: SystemDef; jobs: Job[] } {
  const def = (system.preprocessDefs ?? []).find((d) => d.id === defId);
  if (!def || def.name === newName) return { system, jobs };
  const old = def.name;
  return {
    system: {
      ...system,
      preprocessDefs: (system.preprocessDefs ?? []).map((d) =>
        d.id === defId ? { ...d, name: newName } : d,
      ),
    },
    jobs: jobs.map((job) => ({
      ...job,
      units: mapUnits(job.units, (u) =>
        old !== '' && u.preprocessRefName === old ? { ...u, preprocessRefName: newName } : u,
      ),
    })),
  };
}

/** Rename a model definition; block modelName references follow. */
export function renameModel(
  system: SystemDef,
  jobs: Job[],
  modelId: string,
  newName: string,
): { system: SystemDef; jobs: Job[] } {
  const model = (system.models ?? []).find((m) => m.id === modelId);
  if (!model || model.name === newName) return { system, jobs };
  const old = model.name;
  return {
    system: {
      ...system,
      models: (system.models ?? []).map((m) => (m.id === modelId ? { ...m, name: newName } : m)),
    },
    jobs: jobs.map((job) => ({
      ...job,
      units: mapUnits(job.units, (u) => (old !== '' && u.modelName === old ? { ...u, modelName: newName } : u)),
    })),
  };
}
