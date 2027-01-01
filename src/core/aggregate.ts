import type { RunResult } from './types';

// Work-analysis aggregation over saved runs (2027-01-01): per job,
// run count / OK rate / duration, and for state-machine outputs the
// per-state stay statistics. Pure function over RunResult[] so it is
// unit-testable and the log tab only renders it.
//
// State stays are derived from the block outputs: each transition
// event carries the stay in its `from` state; the residual between
// stateDurations[state] and the event stays of that state is the
// final stay (the state the block ended in). A run with durations
// but no events (single state) counts each duration as one stay.

export interface StateStayStats {
  state: string;
  /** Number of times the state was entered (stays) across runs. */
  visits: number;
  totalStayMs: number;
  avgStayMs: number;
  maxStayMs: number;
}

export interface JobRunStats {
  jobId: string;
  jobName: string;
  runCount: number;
  okCount: number;
  ngCount: number;
  /** okCount / runCount, 0 when there are no runs. */
  okRate: number;
  /** Runs whose started/finished timestamps parsed to a duration. */
  durationCount: number;
  avgDurationMs: number;
  maxDurationMs: number;
  states: StateStayStats[];
}

interface TransitionEventLike {
  from?: unknown;
  stayMs?: unknown;
}

function stateStaysOfRun(run: RunResult): Map<string, number[]> {
  const stays = new Map<string, number[]>();
  const push = (state: string, ms: number) => {
    if (!state || !Number.isFinite(ms) || ms < 0) return;
    const list = stays.get(state) ?? [];
    list.push(ms);
    stays.set(state, list);
  };
  for (const unit of run.units ?? []) {
    const outputs = unit.outputs ?? {};
    const durations = outputs.stateDurations;
    const events = outputs.transitions;
    if (!durations || typeof durations !== 'object' || Array.isArray(durations)) continue;
    const eventStays = new Map<string, number>();
    if (Array.isArray(events)) {
      for (const e of events as TransitionEventLike[]) {
        if (typeof e?.from === 'string' && typeof e?.stayMs === 'number') {
          push(e.from, e.stayMs);
          eventStays.set(e.from, (eventStays.get(e.from) ?? 0) + e.stayMs);
        }
      }
    }
    for (const [state, total] of Object.entries(durations as Record<string, unknown>)) {
      if (typeof total !== 'number' || !Number.isFinite(total)) continue;
      const residual = total - (eventStays.get(state) ?? 0);
      // Residual is the final stay in this state. A zero residual
      // with no events still means the state was entered once
      // (instant terminal), so count it as a 0ms stay.
      if (residual > 0 || (!eventStays.has(state) && residual === 0)) push(state, Math.max(0, residual));
    }
  }
  return stays;
}

export function summarizeRuns(runs: RunResult[]): JobRunStats[] {
  const byJob = new Map<string, {
    jobId: string;
    jobName: string;
    runCount: number;
    okCount: number;
    ngCount: number;
    durationCount: number;
    totalDurationMs: number;
    maxDurationMs: number;
    stays: Map<string, number[]>;
  }>();
  for (const run of runs ?? []) {
    const key = run.jobId || run.jobName;
    let agg = byJob.get(key);
    if (!agg) {
      agg = {
        jobId: run.jobId,
        jobName: run.jobName,
        runCount: 0,
        okCount: 0,
        ngCount: 0,
        durationCount: 0,
        totalDurationMs: 0,
        maxDurationMs: 0,
        stays: new Map(),
      };
      byJob.set(key, agg);
    }
    agg.jobName = run.jobName;
    agg.runCount++;
    if (run.judgement === 'OK') agg.okCount++;
    else if (run.judgement === 'NG') agg.ngCount++;
    const durationMs = Date.parse(run.finishedAt) - Date.parse(run.startedAt);
    if (Number.isFinite(durationMs) && durationMs >= 0) {
      agg.durationCount++;
      agg.totalDurationMs += durationMs;
      agg.maxDurationMs = Math.max(agg.maxDurationMs, durationMs);
    }
    for (const [state, list] of stateStaysOfRun(run)) {
      const all = agg.stays.get(state) ?? [];
      all.push(...list);
      agg.stays.set(state, all);
    }
  }
  return [...byJob.values()]
    .map((agg) => ({
      jobId: agg.jobId,
      jobName: agg.jobName,
      runCount: agg.runCount,
      okCount: agg.okCount,
      ngCount: agg.ngCount,
      okRate: agg.runCount ? agg.okCount / agg.runCount : 0,
      durationCount: agg.durationCount,
      avgDurationMs: agg.durationCount ? agg.totalDurationMs / agg.durationCount : 0,
      maxDurationMs: agg.maxDurationMs,
      states: [...agg.stays.entries()]
        .map(([state, list]) => {
          const totalStayMs = list.reduce((a, b) => a + b, 0);
          return {
            state,
            visits: list.length,
            totalStayMs,
            avgStayMs: list.length ? totalStayMs / list.length : 0,
            maxStayMs: list.length ? Math.max(...list) : 0,
          };
        })
        .sort((a, b) => a.state.localeCompare(b.state)),
    }))
    .sort((a, b) => a.jobName.localeCompare(b.jobName));
}
