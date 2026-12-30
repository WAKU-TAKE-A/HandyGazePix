import { ExpressionEvaluator } from './expression';
import { findUnitType } from './unitCatalog';

// Pure helpers behind the GUI expression input (src/ui/ExpressionInput):
// token insertion at the caret and the live syntax check. They live in
// core so the unit tests can cover them; the UI component only renders.

export interface ExpressionBlockSource {
  name: string;
  kind: string;
  inspectionType?: string;
  roiRefs?: string[];
}

export type ExpressionInputMode = 'final' | 'unit-judgement' | 'condition' | 'arithmetic';

const IDENT_EDGE = /[A-Za-z0-9_ぁ-んァ-ヶ一-龯々ー)\]"']/;
const OPERATOR_EDGE = /[+\-*/%<>=!&|]/;

/** Insert a helper token (operator chip, picked output / variable /
 * function) at the caret, padding with a space wherever the token
 * would otherwise glue onto its neighbour. The old code padded only
 * operator chips, so tapping "and" (which inserts no trailing space
 * at the end of the text) and then picking an output produced
 * `検査001.ok and検査002.ok`, an unknown name. Padding is symmetric:
 * word-like and operator edges get a space, while `(`, `[`, `.`, `)`,
 * `]`, `,` never do, so `abs(検査001.count)` and `RetRoi[0]` stay
 * intact. */
export function insertExpressionToken(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  token: string,
): { value: string; caret: number } {
  const len = value.length;
  const start = Math.max(0, Math.min(len, selectionStart));
  const end = Math.max(start, Math.min(len, selectionEnd));
  const before = value.slice(0, start);
  const after = value.slice(end);
  // A quote glues to the string content it opens or closes: the
  // arithmetic quote chip after an identifier is a closing quote
  // (`abc"` -- no space before it), and placed before existing text
  // it is an opening quote (`"abc` -- no space after it). Likewise
  // a token inserted right after an opening quote, or right before
  // a closing quote, must not be padded away from the string.
  const isQuoteToken = token === '"' || token === "'";
  // Inside a string literal (odd quote count before the caret) the
  // inserted text is string content, never padded.
  const inString =
    (before.match(/"/g)?.length ?? 0) % 2 === 1 ||
    (before.match(/'/g)?.length ?? 0) % 2 === 1;
  const needsLeftSpace =
    !inString &&
    before.length > 0 &&
    !/\s$/.test(before) &&
    !/[(.\["']$/.test(before) &&
    !/^[)\],.]/.test(token) &&
    !(isQuoteToken && IDENT_EDGE.test(before[before.length - 1])) &&
    (IDENT_EDGE.test(before[before.length - 1]) || OPERATOR_EDGE.test(before[before.length - 1]));
  const needsRightSpace =
    !inString &&
    after.length > 0 &&
    !/^\s/.test(after) &&
    !/^[)\],."']/.test(after) &&
    !/[(.\[]$/.test(token) &&
    !isQuoteToken &&
    (IDENT_EDGE.test(token[token.length - 1]) || OPERATOR_EDGE.test(token[token.length - 1]));
  const inserted = `${needsLeftSpace ? ' ' : ''}${token}${needsRightSpace ? ' ' : ''}`;
  return {
    value: `${before}${inserted}${after}`,
    caret: before.length + inserted.length,
  };
}

export function outputsForBlock(
  b: ExpressionBlockSource,
  includeJudgement: boolean,
): { key: string; label: string }[] {
  const def = findUnitType(b.kind, b.inspectionType);
  const out: { key: string; label: string }[] = [];
  if (includeJudgement) {
    out.push({ key: 'ok', label: 'ok（OK判定）' });
    out.push({ key: 'ng', label: 'ng（NG判定）' });
    out.push({ key: '判定', label: '判定（"OK" / "NG"）' });
  }
  for (const o of def?.outputs ?? []) {
    out.push({ key: o.key, label: `${o.key}（${o.label}）` });
  }
  if (!includeJudgement && (b.roiRefs?.length ?? 0) > 1) {
    for (const r of b.roiRefs ?? []) {
      for (const o of def?.outputs ?? []) {
        out.push({ key: `${r}.${o.key}`, label: `${r}.${o.key}（${o.label}）` });
      }
    }
  }
  return out;
}

// Runtime failures of the mock evaluation are not syntax errors: the
// mock resolver returns 1 for every reference, so a denominator that
// happens to evaluate to 0 (`a.x / (a.y - 1)`) or a subscript into a
// value the mock made a scalar (`ブロック.RetRoi[0].area`,
// `job.values[1]`) used to be reported as a broken expression.
const RUNTIME_ONLY_ERROR = /ゼロ除算|配列ではありません|添字.*範囲外/;

/** Live syntax/reference check for the expression input. Returns null
 * when the text is empty and empty is allowed (final judgement,
 * switch condition, repeat until, unit judgement). */
export function checkExpressionSyntax(
  text: string,
  mode: ExpressionInputMode,
  blocks: ExpressionBlockSource[],
  selfBlock: ExpressionBlockSource | undefined,
  variableNames: string[],
  allowEmpty: boolean,
): { ok: boolean; message: string } | null {
  const trimmed = text.trim();
  if (!trimmed) {
    if (allowEmpty) return null;
    return { ok: false, message: '式が未入力です' };
  }
  const varSet = new Set(variableNames);
  const blockNames = blocks.map((b) => b.name);
  const selfOutputs = new Set(
    (selfBlock ? outputsForBlock(selfBlock, true) : []).map((o) => o.key),
  );
  const resolveMock = (name: string): number => {
    if (varSet.has(name)) return 1;
    if (mode === 'unit-judgement') {
      if (selfOutputs.has(name) || selfOutputs.has(name.split('.')[0])) return 1;
      // Allow ROI-qualified output keys inside a block expression.
      if (selfBlock?.roiRefs?.some((r) => name.startsWith(`${r}.`))) return 1;
      throw new Error(`未知の出力: ${name}`);
    }
    for (const b of blockNames) {
      if (name.startsWith(`${b}.`)) return 1;
    }
    throw new Error(`参照できません: ${name}`);
  };
  const evaluator = new ExpressionEvaluator(resolveMock, true);
  try {
    if (mode === 'arithmetic') {
      const lines = trimmed.split('\n').filter((l) => l.trim());
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const m = line.match(/^\s*([\w\u3040-\u30ff\u3400-\u9fff.]+)\s*=\s*(.+)$/);
        if (!m) return { ok: false, message: `${i + 1}行目: 代入式「変数 = 式」にしてください` };
        if (varSet.size > 0 && !varSet.has(m[1])) {
          return { ok: false, message: `${i + 1}行目: 代入先「${m[1]}」が未宣言です` };
        }
        evaluator.evaluate(m[2]);
      }
      return { ok: true, message: '構文OK' };
    }
    evaluator.evaluate(trimmed);
    return { ok: true, message: '構文OK' };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (RUNTIME_ONLY_ERROR.test(message)) return { ok: true, message: '構文OK' };
    return { ok: false, message };
  }
}
