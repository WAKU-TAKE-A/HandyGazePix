// Center-AF prefocus planning (2026-12-28: 「実行押したら瞬間で
// 撮像してほしい」). The device log showed press -> capture taking
// ~1s, of which the center-AF wait after the press was 623ms -- the
// largest stage. The fix is not to skip AF (that would silently
// degrade a center-AF capture condition) but to keep the center
// metering point focused during preview, so at press time the AF
// wait has already happened.
//
// Android CameraX FocusMeteringAction (what VisionCamera's focus()
// calls) auto-cancels after 5s by default, after which continuous
// AF resumes without the center metering bias. So a prefocus stays
// "the center-AF state the condition asked for" for a few seconds;
// the preview re-issues it before that window closes, and a capture
// inside the window does not wait again.

/** How long a completed center prefocus counts as still in effect.
 * Kept under CameraX's 5s FocusMeteringAction auto-cancel. */
export const PREFOCUS_VALID_MS = 4500;

/** Preview re-issue cadence target: refresh before validity ends. */
export const PREFOCUS_REFRESH_MS = 3500;

export type CenterFocusDecision =
  /** Prefocus completed recently; shoot immediately, no AF wait. */
  | { action: 'prefocused'; ageMs: number }
  /** A center focus started before the press is still running;
   * wait only for its remainder. */
  | { action: 'await-inflight'; ageMs: number | null }
  /** No usable prefocus (never focused, stale, or position just
   * switched); run center AF now and wait for it. */
  | { action: 'fresh'; ageMs: number | null };

export function decideCenterFocus(input: {
  now: number;
  /** Completion time of the last center focus, null if none. */
  lastCenterFocusAt: number | null;
  /** A center focus call is currently in flight. */
  centerFocusInFlight: boolean;
}): CenterFocusDecision {
  const ageMs = input.lastCenterFocusAt === null ? null : input.now - input.lastCenterFocusAt;
  if (input.centerFocusInFlight) return { action: 'await-inflight', ageMs };
  if (ageMs !== null && ageMs >= 0 && ageMs < PREFOCUS_VALID_MS) {
    return { action: 'prefocused', ageMs };
  }
  return { action: 'fresh', ageMs };
}

/** Whether the preview should (re-)issue center prefocus now. */
export function shouldPrefocus(input: {
  now: number;
  lastCenterFocusAt: number | null;
  centerFocusInFlight: boolean;
  ready: boolean;
}): boolean {
  if (!input.ready || input.centerFocusInFlight) return false;
  if (input.lastCenterFocusAt === null) return true;
  return input.now - input.lastCenterFocusAt >= PREFOCUS_REFRESH_MS;
}
