import type { Job, SystemDef } from './types';

// Definition-file load/save policy (invariants §5): "no file yet"
// (first launch) and "file exists but is broken" are different
// states. Defaults may be saved over a missing file, never over a
// corrupt one, and never before the initial load has finished --
// the app starts with default state in memory, so an unguarded
// save effect would overwrite the real definitions.json at boot.

export type ParsedDefinitions =
  | { status: 'ok'; system: SystemDef; jobs: Job[] }
  | { status: 'corrupt'; error: string };

export function parseDefinitions(text: string): ParsedDefinitions {
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || !parsed.system || !Array.isArray(parsed.jobs)) {
      throw new Error('system / jobs がありません');
    }
    return { status: 'ok', system: parsed.system, jobs: parsed.jobs };
  } catch (e) {
    return {
      status: 'corrupt',
      error: `定義ファイルが壊れています: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

/** Saving is allowed only after the initial load completed and
 * only when it did not find a corrupt file. */
export function shouldSaveDefinitions(loadFinished: boolean, loadError: string | null): boolean {
  return loadFinished && !loadError;
}
