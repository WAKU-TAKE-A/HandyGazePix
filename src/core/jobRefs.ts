import { resolveByNameOrId } from './captureRefs';
import type { FlowUnit, Job } from './types';
import { collectExecutedUnits } from './unitTree';

export interface JobRefTarget {
  jobName?: string;
  jobId?: string;
  pathSuffix: string;
}

/** Single source of truth for external job references emitted by a unit
 * (job-call, repeat.params.jobName, switch/state-machine cases[].jobName). */
export function jobRefsOfUnit(unit: FlowUnit): JobRefTarget[] {
  const out: JobRefTarget[] = [];
  if (unit.kind === 'job-call') {
    const jobName = typeof unit.params?.jobName === 'string' && unit.params.jobName.trim() ? unit.params.jobName.trim() : undefined;
    const jobId = typeof unit.params?.jobId === 'string' && unit.params.jobId.trim() ? unit.params.jobId.trim() : undefined;
    if (jobName || jobId) out.push({ jobName, jobId, pathSuffix: '' });
  } else if (unit.kind === 'repeat') {
    const jobName = typeof unit.params?.jobName === 'string' && unit.params.jobName.trim() ? unit.params.jobName.trim() : undefined;
    if (jobName) out.push({ jobName, pathSuffix: '.params.jobName' });
  } else if (unit.kind === 'switch' || unit.kind === 'state-machine') {
    for (const [j, kase] of (unit.cases ?? []).entries()) {
      const jobName = typeof kase.jobName === 'string' && kase.jobName.trim() ? kase.jobName.trim() : undefined;
      if (jobName) out.push({ jobName, pathSuffix: `.cases[${j}].jobName` });
    }
  }
  return out;
}

/** Collect the job references that can actually execute inside a unit
 * tree. Children of a job-specified repeat / switch case never run,
 * so a job reference buried in them must not create a cycle error
 * (the ignored-body / ignored-units warning already flags the dead
 * children themselves). */
export function collectJobRefsInUnits(units: FlowUnit[]): JobRefTarget[] {
  return collectExecutedUnits(units).flatMap((u) => jobRefsOfUnit(u));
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
