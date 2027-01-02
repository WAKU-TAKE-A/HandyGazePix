// Mermaid stateDiagram-v2 export for a state-machine block, so the
// operator can eyeball the flow as a diagram (paste into any
// Mermaid renderer). Structural checks cannot judge intent; a
// picture of every transition is the human check. State labels get
// generated aliases (s0, s1, ...) because labels may contain
// characters Mermaid identifiers do not accept.
import type { FlowUnit } from './types';

export function stateMachineMermaid(unit: FlowUnit): string {
  const cases = unit.cases ?? [];
  const alias = new Map<string, string>();
  cases.forEach((c, i) => { if (!alias.has(c.label)) alias.set(c.label, `s${i}`); });
  const id = (label: string) => alias.get(label) ?? label;
  const lines: string[] = [
    // Pin a light theme with dark text: dark-mode viewers otherwise
    // render white boxes with invisible white labels.
    "%%{init: {'theme': 'base', 'themeVariables': {'primaryColor': '#e3f2fd', 'primaryTextColor': '#000000', 'primaryBorderColor': '#1976d2', 'lineColor': '#333333', 'textColor': '#000000'}}}%%",
    'stateDiagram-v2',
  ];
  for (const c of cases) {
    lines.push(`    state "${c.label.replace(/"/g, "'")}" as ${id(c.label)}`);
  }
  const initial = typeof unit.params?.initialState === 'string' ? unit.params.initialState.trim() : '';
  if (initial && alias.has(initial)) lines.push(`    [*] --> ${id(initial)}`);
  for (const c of cases) {
    if (c.terminal) lines.push(`    ${id(c.label)} --> [*]`);
    for (const t of c.transitions ?? []) {
      const cond = typeof t.condition === 'string' ? t.condition.trim() : '';
      lines.push(`    ${id(c.label)} --> ${id(t.next)}${cond ? `: ${cond.replace(/\n/g, ' ')}` : ''}`);
    }
    if (c.timeoutNext) lines.push(`    ${id(c.label)} --> ${id(c.timeoutNext)}: timeout`);
    if (c.errorNext) lines.push(`    ${id(c.label)} --> ${id(c.errorNext)}: error`);
  }
  return lines.join('\n');
}
