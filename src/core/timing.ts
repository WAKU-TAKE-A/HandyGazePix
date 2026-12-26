// Stage timing for first-capture latency investigation (2026-12-25).
// A StageTimer records marks; summary() reports each stage as the time
// since the previous mark, so a log line like
//   capture_timing {totalMs: 2400, stages:{permission:3, focus:1500,
//   take_photo:880}}
// shows exactly where the wait went. Clock is injectable for tests.
export class StageTimer {
  private readonly startedAt: number;
  private lastAt: number;
  private readonly stages: Record<string, number> = {};
  private readonly now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
    this.startedAt = now();
    this.lastAt = this.startedAt;
  }

  /** Close the named stage (time since the previous mark). */
  mark(name: string): number {
    const t = this.now();
    const ms = t - this.lastAt;
    // Repeated stage names accumulate instead of overwriting.
    this.stages[name] = (this.stages[name] ?? 0) + ms;
    this.lastAt = t;
    return ms;
  }

  elapsedMs(): number {
    return this.now() - this.startedAt;
  }

  summary(): { totalMs: number; stages: Record<string, number> } {
    return { totalMs: this.now() - this.startedAt, stages: { ...this.stages } };
  }
}
