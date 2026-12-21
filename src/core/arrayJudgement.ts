// Array output judgement, common to every block (推測・判断待ち 2026-12-19).
// Selector notation in JudgementCondition.output and judgement expressions:
//   area          scalar (or whole array when aggregate is set)
//   widths[0]     single element (negative counts from the end)
//   widths[*]     all elements
//   widths[1:5]   Python-style slice, end exclusive
//   widths[:10]   from the start, widths[5:] to the end
//   rois[*].width field of each element (ROI arrays judged by numeric field)
// Decisions (判断待ち): empty selection is NG except aggregate 'count'
// (compares 0); out-of-range single index is NG with reason; default
// aggregate for a selection is 'all'; 'any' requires at least one match;
// max/min/mean/count reduce to one number before comparing.
import type { JudgementCondition, Value } from './types';

export type Aggregate = 'all' | 'any' | 'max' | 'min' | 'mean' | 'count';
export const AGGREGATES: Aggregate[] = ['all', 'any', 'max', 'min', 'mean', 'count'];

export interface Selector { base: string; index?: number; slice?: { start?: number; end?: number }; field?: string; raw: string }

export function parseSelector(raw: string): Selector | null {
  const m = raw.match(/^([A-Za-z_\u3040-\u30ff\u3400-\u9fff][\w\u3040-\u30ff\u3400-\u9fff]*)(?:\[([^\]]*)\])?(?:\.([A-Za-z_][\w]*))?$/);
  if (!m) return null;
  const [, base, bracket, field] = m;
  if (bracket === undefined) return { base, field, raw };
  const b = bracket.trim();
  if (b === '*') return { base, slice: {}, field, raw };
  if (/^-?\d+$/.test(b)) return { base, index: Number(b), field, raw };
  const s = b.match(/^(-?\d*):(-?\d*)$/);
  if (s) return { base, slice: { start: s[1] === '' ? undefined : Number(s[1]), end: s[2] === '' ? undefined : Number(s[2]) }, field, raw };
  return null;
}

export function sliceArray<T>(arr: T[], slice: { start?: number; end?: number }): T[] {
  const n = arr.length;
  const norm = (v: number | undefined, fallback: number) => {
    if (v === undefined) return fallback;
    return Math.max(0, Math.min(n, v < 0 ? n + v : v));
  };
  const start = norm(slice.start, 0);
  const end = norm(slice.end, n);
  return end <= start ? [] : arr.slice(start, end);
}

/** Resolve a selector against block outputs. Returns selected values. */
export function selectValues(outputs: Record<string, Value>, sel: Selector): { values: unknown[]; error?: string } {
  if (!(sel.base in outputs)) return { values: [], error: `${sel.base}が出力にありません` };
  const raw = outputs[sel.base];
  let items: unknown[];
  if (sel.index !== undefined) {
    if (!Array.isArray(raw)) return { values: [], error: `${sel.base}は配列ではありません` };
    const idx = sel.index < 0 ? raw.length + sel.index : sel.index;
    if (idx < 0 || idx >= raw.length) return { values: [], error: `${sel.raw}が範囲外です（要素数: ${raw.length}）` };
    items = [raw[idx]];
  } else if (sel.slice) {
    if (!Array.isArray(raw)) return { values: [], error: `${sel.base}は配列ではありません` };
    items = sliceArray(raw as unknown[], sel.slice);
  } else {
    items = Array.isArray(raw) ? [...(raw as unknown[])] : [raw];
  }
  if (sel.field) {
    items = items.map((it) => (it && typeof it === 'object' ? (it as Record<string, unknown>)[sel.field!] : undefined));
  }
  return { values: items };
}

function compareOne(v: unknown, cond: JudgementCondition): string | null {
  if (cond.equals !== undefined) return v === cond.equals ? null : `${String(cond.equals)}ではありません（現在: ${String(v)}）`;
  if (typeof v !== 'number' || !Number.isFinite(v)) return `数値ではありません（現在: ${String(v)}）`;
  if (cond.min !== undefined && v < cond.min) return `下限${cond.min}未満です（現在: ${v}）`;
  if (cond.max !== undefined && v > cond.max) return `上限${cond.max}超です（現在: ${v}）`;
  return null;
}

/** Judge one condition; returns NG reason or null when OK. */
export function judgeCondition(outputs: Record<string, Value>, cond: JudgementCondition): string | null {
  const key = cond.roi ? `${cond.roi}.${cond.output}` : cond.output;
  // ROI-prefixed outputs are stored as "roiName.key"; the selector applies
  // to the part after the ROI prefix when present.
  let source = outputs;
  let output = cond.output;
  if (cond.roi) {
    const sel = parseSelector(cond.output);
    if (sel && `${cond.roi}.${sel.base}` in outputs) {
      source = { [sel.base]: outputs[`${cond.roi}.${sel.base}`] };
    }
  }
  const sel = parseSelector(output);
  if (!sel) return `${key}の出力指定が不正です`;
  const { values, error } = selectValues(source, sel);
  if (error) return error;
  const aggregate: Aggregate = cond.aggregate ?? (sel.index !== undefined || (!sel.slice && !Array.isArray(source[sel.base])) ? 'all' : 'all');
  if (aggregate === 'count') {
    const reason = compareOne(values.length, cond);
    return reason ? `${key}の個数が${reason}` : null;
  }
  if (!values.length) return `${key}の対象がありません（空配列）`;
  if (aggregate === 'max' || aggregate === 'min' || aggregate === 'mean') {
    const nums = values.map(Number);
    if (nums.some((n) => !Number.isFinite(n))) return `${key}に数値でない要素があります`;
    const reduced = aggregate === 'max' ? Math.max(...nums) : aggregate === 'min' ? Math.min(...nums) : nums.reduce((a, b) => a + b, 0) / nums.length;
    const reason = compareOne(reduced, cond);
    return reason ? `${key}の${aggregate === 'max' ? '最大値' : aggregate === 'min' ? '最小値' : '平均値'}が${reason}` : null;
  }
  if (aggregate === 'any') {
    return values.some((v) => compareOne(v, cond) === null) ? null : `${key}のどれも条件を満たしません（要素数: ${values.length}）`;
  }
  for (let i = 0; i < values.length; i++) {
    const reason = compareOne(values[i], cond);
    if (reason) return values.length > 1 ? `${key}の要素${i}が${reason}` : `${key}が${reason}`;
  }
  return null;
}
