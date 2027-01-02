// Pure helpers for the setup-confirm block (operator selection +
// checklist), shared between ExecutionEngine, App.tsx's
// SetupConfirmSheet, and unit tests. Lists are comma-separated
// strings in params so the setting JSON stays readable and easy
// for an AI agent to write.

export interface SetupConfirmOutcome {
  action: 'confirmed' | 'cancelled';
  operator: string;
  checked: string[];
}

/** Parse a comma / Japanese-comma / newline separated list param. */
export function parseSetupList(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((v) => String(v ?? '').trim()).filter(Boolean);
  if (typeof raw !== 'string') return [];
  return raw.split(/[,、\r\n]+/).map((s) => s.trim()).filter(Boolean);
}
