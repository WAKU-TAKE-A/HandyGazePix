// Pure helpers for variable-button `wait` prompts (shared between
// ExecutionEngine, App.tsx's BottomPromptSheet, and unit tests).

export type WaitAction = 'pressed' | 'timeout' | 'cancelled';

export interface WaitPromptOutcome {
  action: WaitAction;
  button?: string;
  buttonIndex?: number;
}

export type WaitHookResult = WaitAction | WaitPromptOutcome;

export interface ResolvedWaitOutcome {
  action: WaitAction;
  button: string;
  buttonIndex: number;
  reason: string;
  judgement: 'OK' | 'NG';
  abort: boolean;
}

/** Parse `params.buttons` into a trimmed, non-empty list of button labels.
 * Accepts comma / Japanese-comma / newline separated strings or a string array. */
export function parseWaitButtons(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((v) => String(v ?? '').trim()).filter(Boolean);
  }
  if (typeof raw !== 'string') return [];
  return raw
    .split(/[,、\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Effective buttons shown on a wait prompt (falls back to the legacy Next button). */
export function effectiveWaitButtons(raw: unknown): string[] {
  const parsed = parseWaitButtons(raw);
  return parsed.length > 0 ? parsed : ['次へ'];
}

/** Normalize a wait hook return value (legacy string or object) into engine outputs. */
export function resolveWaitOutcome(
  result: WaitHookResult,
  params?: Record<string, unknown>,
): ResolvedWaitOutcome {
  const buttons = effectiveWaitButtons(params?.buttons);
  const action: WaitAction = typeof result === 'string' ? result : result.action;
  const reason = String(params?.message ?? '');

  if (action === 'cancelled') {
    return {
      action,
      button: typeof result === 'object' && result.button !== undefined ? result.button : '途中終了',
      buttonIndex: -1,
      reason,
      judgement: 'OK',
      abort: true,
    };
  }
  if (action === 'timeout') {
    return {
      action,
      button: typeof result === 'object' && result.button !== undefined ? result.button : '',
      buttonIndex: -1,
      reason,
      judgement: 'NG',
      abort: params?.timeoutAction === 'abort',
    };
  }
  const idx =
    typeof result === 'object' && typeof result.buttonIndex === 'number'
      ? result.buttonIndex
      : typeof result === 'object' && result.button !== undefined
        ? buttons.indexOf(result.button)
        : 0;
  const button =
    typeof result === 'object' && result.button !== undefined
      ? result.button
      : buttons[idx] ?? buttons[0] ?? '次へ';
  return {
    action: 'pressed',
    button,
    buttonIndex: idx >= 0 ? idx : 0,
    reason,
    judgement: 'OK',
    abort: false,
  };
}
