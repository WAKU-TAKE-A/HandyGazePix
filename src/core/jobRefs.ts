import { resolveByNameOrId } from './captureRefs';
import type { FlowUnit, Job } from './types';

export interface JobRefTarget {
  jobName?: string;
  jobId?: string;
  pathSuffix: string;
}

/** Single source of truth for external job references emitted by a unit
 * (job-call, repeat.params.jobName, and switch.cases[].jobName). */
export function jobRefsOfUnit(unit: FlowUnit): JobRefTarget[] {
  const out: JobRefTarget[] = [];
  if (unit.kind === 'job-call') {
    const jobName = typeof unit.params?.jobName === 'string' && unit.params.jobName.trim() ? unit.params.jobName.trim() : undefined;
    const jobId = typeof unit.params?.jobId === 'string' && unit.params.jobId.trim() ? unit.params.jobId.trim() : undefined;
    if (jobName || jobId) out.push({ jobName, jobId, pathSuffix: '' });
  } else if (unit.kind === 'repeat') {
    const jobName = typeof unit.params?.jobName === 'string' && unit.params.jobName.trim() ? unit.params.jobName.trim() : undefined;
    if (jobName) out.push({ jobName, pathSuffix: '.params.jobName' });
  } else if (unit.kind === 'switch') {
    for (const [j, kase] of (unit.cases ?? []).entries()) {
      const jobName = typeof kase.jobName === 'string' && kase.jobName.trim() ? kase.jobName.trim() : undefined;
      if (jobName) out.push({ jobName, pathSuffix: `.cases[${j}].jobName` });
    }
  }
  return out;
}

/** Recursively collect every job reference inside a unit tree (including
 * nested switch cases and repeat bodies so hidden cycles are also caught). */
export function collectJobRefsInUnits(units: FlowUnit[]): JobRefTarget[] {
  const out: JobRefTarget[] = [];
  const walk = (list: FlowUnit[]) => {
    for (const u of list) {
      out.push(...jobRefsOfUnit(u));
      if (u.body?.length) walk(u.body);
      for (const kase of u.cases ?? []) {
        if (kase.units?.length) walk(kase.units);
      }
    }
  };
  walk(units);
  return out;
}

/** Detect direct or indirect job call recursion starting from `startJob`.
 * Returns the cycle path of job names (e.g. ["A", "B", "A"]) or null. */
export function findJobCallCycle(startJob: Job, jobs: Job[]): string[] | null {
  const stack: Job[] = [];
  const stackIndex = new Map<string, number>();
  const done = new Set<string>();

  const dfs = (cur: Job): string[] | null => {
    if (stackIndex.has(cur.id)) {
      const from = stackIndex.get(cur.id)!;
      return [...stack.slice(from).map((j) => j.name), cur.name];
    }
    if (done.has(cur.id)) return null;
    stackIndex.set(cur.id, stack.length);
    stack.push(cur);
    for (const ref of collectJobRefsInUnits(cur.units)) {
      const resolved = resolveByNameOrId(jobs, ref.jobName, ref.jobId, 'ジョブ');
      if (!resolved.ok) continue;
      const cycle = dfs(resolved.value);
      if (cycle) return cycle;
    }
    stack.pop();
    stackIndex.delete(cur.id);
    done.add(cur.id);
    return null;
  };

  return dfs(startJob);
}
