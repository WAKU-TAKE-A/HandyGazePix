import type { FlowUnit } from './types';

export type InsertTarget =
  | { kind: 'root'; index: number }
  | { kind: 'switch-case'; unitId: string; caseId: string; index: number }
  | { kind: 'repeat-body'; unitId: string; index: number };

export type UnitParent =
  | { kind: 'root' }
  | { kind: 'switch-case'; unitId: string; caseId: string }
  | { kind: 'repeat-body'; unitId: string };

export function updateUnitById(
  units: FlowUnit[],
  unitId: string,
  updater: (u: FlowUnit) => FlowUnit,
): FlowUnit[] {
  return units.map((u) => {
    if (u.id === unitId) return updater(u);
    let next = u;
    if (u.cases) {
      next = {
        ...next,
        cases: u.cases.map((c) => ({ ...c, units: updateUnitById(c.units ?? [], unitId, updater) })),
      };
    }
    if (u.body) {
      next = { ...next, body: updateUnitById(u.body, unitId, updater) };
    }
    return next;
  });
}

export function deleteUnitById(units: FlowUnit[], unitId: string): FlowUnit[] {
  return units
    .filter((u) => u.id !== unitId)
    .map((u) => {
      let next = u;
      if (u.cases) {
        next = {
          ...next,
          cases: u.cases.map((c) => ({ ...c, units: deleteUnitById(c.units ?? [], unitId) })),
        };
      }
      if (u.body) {
        next = { ...next, body: deleteUnitById(u.body, unitId) };
      }
      return next;
    });
}

export function replaceListAt(
  units: FlowUnit[],
  parent: UnitParent,
  updater: (list: FlowUnit[]) => FlowUnit[],
): FlowUnit[] {
  if (parent.kind === 'root') return updater(units);
  if (parent.kind === 'switch-case') {
    return updateUnitById(units, parent.unitId, (u) => ({
      ...u,
      cases: (u.cases ?? []).map((c) =>
        c.id === parent.caseId ? { ...c, units: updater(c.units ?? []) } : c,
      ),
    }));
  }
  return updateUnitById(units, parent.unitId, (u) => ({ ...u, body: updater(u.body ?? []) }));
}

export function insertUnitIntoTarget(
  units: FlowUnit[],
  target: InsertTarget,
  made: FlowUnit,
): FlowUnit[] {
  if (target.kind === 'root') {
    const next = [...units];
    next.splice(target.index, 0, made);
    return next;
  }
  if (target.kind === 'switch-case') {
    return updateUnitById(units, target.unitId, (u) => ({
      ...u,
      cases: (u.cases ?? []).map((c) => {
        if (c.id !== target.caseId) return c;
        const list = [...(c.units ?? [])];
        list.splice(target.index, 0, made);
        return { ...c, units: list };
      }),
    }));
  }
  return updateUnitById(units, target.unitId, (u) => {
    const list = [...(u.body ?? [])];
    list.splice(target.index, 0, made);
    return { ...u, body: list };
  });
}

export function collectPrecedingUnits(units: FlowUnit[], target: InsertTarget): FlowUnit[] {
  if (target.kind === 'root') return units.slice(0, target.index);
  const search = (list: FlowUnit[], acc: FlowUnit[]): FlowUnit[] | null => {
    for (let i = 0; i < list.length; i++) {
      const u = list[i];
      const before = [...acc, ...list.slice(0, i + 1)];
      if (target.kind === 'switch-case' && u.id === target.unitId) {
        const c = (u.cases ?? []).find((x) => x.id === target.caseId);
        return [...before, ...(c?.units ?? []).slice(0, target.index)];
      }
      if (target.kind === 'repeat-body' && u.id === target.unitId) {
        return [...before, ...(u.body ?? []).slice(0, target.index)];
      }
      for (const c of u.cases ?? []) {
        const found = search(c.units ?? [], before);
        if (found) return found;
      }
      if (u.body) {
        const found = search(u.body, before);
        if (found) return found;
      }
    }
    return null;
  };
  return search(units, []) ?? units;
}

function hasJobName(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== '';
}

/** Immediate child units that can actually execute. A repeat with an
 * execution job (params.jobName) never runs its body, and a switch /
 * state-machine case with a jobName never runs its units; the engine has exactly
 * this behaviour, so reference counting (job cycles, definition
 * deletion, preview planning, expression candidates) must use the
 * same rule instead of walking every child unconditionally. */
export function executedChildUnits(unit: FlowUnit): FlowUnit[] {
  if (unit.kind === 'repeat') {
    return hasJobName(unit.params?.jobName) ? [] : [...(unit.body ?? [])];
  }
  if (unit.kind === 'switch' || unit.kind === 'state-machine') {
    return (unit.cases ?? []).flatMap((kase) =>
      hasJobName(kase.jobName) ? [] : [...(kase.units ?? [])],
    );
  }
  return [];
}

/** Every unit that can execute, depth-first, parents before children.
 * Dead children of a job-specified repeat / switch case are excluded
 * (including anything nested inside them). */
export function collectExecutedUnits(units: FlowUnit[] | undefined): FlowUnit[] {
  const out: FlowUnit[] = [];
  const walk = (list: FlowUnit[] | undefined) => {
    for (const unit of list ?? []) {
      out.push(unit);
      walk(executedChildUnits(unit));
    }
  };
  walk(units);
  return out;
}

/** Blocks whose outputs a repeat's until expression may reference:
 * the blocks before the repeat plus the executed blocks inside its
 * body (until is evaluated after each body iteration). The repeat
 * block itself is excluded: its own outputs are only set after the
 * whole repeat finishes, so it can never be read from until. When an
 * execution job is specified the body does not run, so its blocks
 * are excluded too. */
export function repeatUntilBlocks<T extends { name: string }>(
  priorBlocks: T[],
  unit: FlowUnit,
): (T | FlowUnit)[] {
  if (unit.kind !== 'repeat') return [...priorBlocks];
  const seen = new Set(priorBlocks.map((b) => b.name));
  const out: (T | FlowUnit)[] = [...priorBlocks];
  for (const bodyUnit of collectExecutedUnits(executedChildUnits(unit))) {
    if (bodyUnit.id === unit.id || seen.has(bodyUnit.name)) continue;
    seen.add(bodyUnit.name);
    out.push(bodyUnit);
  }
  return out;
}

export function moveUnitInList(list: FlowUnit[], index: number, dir: -1 | 1): FlowUnit[] {
  const j = index + dir;
  if (j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[index], next[j]] = [next[j], next[index]];
  return next;
}
