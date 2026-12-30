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

export function moveUnitInList(list: FlowUnit[], index: number, dir: -1 | 1): FlowUnit[] {
  const j = index + dir;
  if (j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[index], next[j]] = [next[j], next[index]];
  return next;
}
